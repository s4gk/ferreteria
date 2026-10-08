import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EstadoDocumentoFiscal } from '@ferreteria/db';
import { PrismaService } from '../prisma/prisma.service';
import { FacturacionService } from './facturacion.service';

/** Estados que todavía no quedaron en firme ante la DIAN. */
const PENDIENTES: EstadoDocumentoFiscal[] = [
  EstadoDocumentoFiscal.PENDIENTE_TRANSMISION,
  EstadoDocumentoFiscal.CONTINGENCIA,
  EstadoDocumentoFiscal.RECHAZADO,
];

/** Espera antes del siguiente intento, en minutos, según el nº de intentos. */
const BACKOFF_MIN = [1, 5, 15, 30, 60, 120, 240];

/** La DIAN exige legalizar la contingencia dentro de las 48 horas. */
const LIMITE_LEGALIZACION_H = 48;

/**
 * Reintento automático de documentos que no lograron transmitirse.
 *
 * Sin esto, una caída del proveedor tecnológico dejaba la factura en
 * CONTINGENCIA para siempre: la venta seguía firme (correcto, la caja no se
 * detiene) pero el documento no se legalizaba nunca y nadie se enteraba.
 *
 * Corre dentro de la API porque es quien tiene el adaptador del puerto DIAN
 * cableado; no necesita broker ni proceso aparte.
 */
@Injectable()
export class ReintentoDianService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReintentoDianService.name);
  private timer?: NodeJS.Timeout;
  private corriendo = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly facturacion: FacturacionService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    if (this.config.get<string>('DIAN_REINTENTO') === 'off') {
      this.logger.warn('Reintento DIAN DESACTIVADO por configuración (DIAN_REINTENTO=off)');
      return;
    }
    const intervalo = Number(this.config.get<string>('DIAN_REINTENTO_MS') ?? 120_000);
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalo);
    this.timer.unref?.();
    this.logger.log(`Reintento DIAN activo cada ${Math.round(intervalo / 1000)}s`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Una pasada: toma los documentos vencidos de espera y los reintenta. */
  async tick(limite = 20) {
    if (this.corriendo) return { revisados: 0, aceptados: 0 }; // evita solapamiento
    this.corriendo = true;
    try {
      const ahora = new Date();
      const documentos = await this.prisma.documentoFiscal.findMany({
        where: {
          estado: { in: PENDIENTES },
          OR: [{ proximoIntentoEn: null }, { proximoIntentoEn: { lte: ahora } }],
        },
        orderBy: { creadoEn: 'asc' },
        take: limite,
        select: { id: true, intentos: true, prefijo: true, numero: true },
      });

      let aceptados = 0;
      for (const doc of documentos) {
        const intentos = doc.intentos + 1;
        try {
          const res = await this.facturacion.transmitir(doc.id);
          const estado = (res as { estado?: string })?.estado;
          if (estado === EstadoDocumentoFiscal.ACEPTADO) {
            aceptados++;
            this.logger.log(`${doc.prefijo}-${doc.numero} legalizado tras ${intentos} intento(s)`);
            await this.prisma.documentoFiscal.update({
              where: { id: doc.id },
              data: { intentos, proximoIntentoEn: null },
            });
            continue;
          }
          await this.programarSiguiente(doc.id, intentos);
        } catch (err) {
          this.logger.warn(
            `Reintento ${intentos} de ${doc.prefijo}-${doc.numero} falló: ${(err as Error)?.message ?? err}`,
          );
          await this.programarSiguiente(doc.id, intentos);
        }
      }

      if (documentos.length > 0) {
        this.logger.log(`Reintento DIAN: ${documentos.length} revisado(s), ${aceptados} aceptado(s)`);
      }
      return { revisados: documentos.length, aceptados };
    } finally {
      this.corriendo = false;
    }
  }

  private async programarSiguiente(id: string, intentos: number) {
    const minutos = BACKOFF_MIN[Math.min(intentos - 1, BACKOFF_MIN.length - 1)] ?? 240;
    await this.prisma.documentoFiscal.update({
      where: { id },
      data: {
        intentos,
        proximoIntentoEn: new Date(Date.now() + minutos * 60_000),
      },
    });
  }

  /**
   * Documentos sin legalizar, con aviso de los que ya pasaron el plazo legal de
   * 48 horas. Alimenta el tablero de la vista DIAN.
   */
  async pendientes() {
    const documentos = await this.prisma.documentoFiscal.findMany({
      where: { estado: { in: PENDIENTES } },
      orderBy: { creadoEn: 'asc' },
      take: 200,
      select: {
        id: true,
        tipo: true,
        estado: true,
        prefijo: true,
        numero: true,
        intentos: true,
        proximoIntentoEn: true,
        mensajeError: true,
        creadoEn: true,
      },
    });
    const ahora = Date.now();
    const lista = documentos.map((d) => {
      const horas = (ahora - d.creadoEn.getTime()) / 3_600_000;
      return {
        ...d,
        numeroCompleto: d.prefijo ? `${d.prefijo}-${d.numero}` : null,
        horasSinLegalizar: Math.floor(horas),
        vencido: horas > LIMITE_LEGALIZACION_H,
      };
    });
    return {
      total: lista.length,
      vencidos: lista.filter((d) => d.vencido).length,
      limiteHoras: LIMITE_LEGALIZACION_H,
      documentos: lista,
    };
  }

  /** Reintento manual e inmediato de un documento (botón del tablero DIAN). */
  async reintentar(id: string) {
    const res = await this.facturacion.transmitir(id);
    const doc = await this.prisma.documentoFiscal.findUnique({
      where: { id },
      select: { estado: true, mensajeError: true, cufe: true, intentos: true },
    });
    await this.prisma.documentoFiscal.update({
      where: { id },
      data: { intentos: { increment: 1 }, proximoIntentoEn: null },
    });
    return { ...doc, resultado: res };
  }
}
