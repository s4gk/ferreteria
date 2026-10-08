import { Injectable } from '@nestjs/common';
import { Prisma, TipoImpuesto } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';

/** Una retención ya calculada, lista para guardarse en `factura_retencion`. */
export interface RetencionCalculada {
  conceptoId: string;
  nombre: string;
  tipo: TipoImpuesto;
  base: Decimal;
  tarifa: Decimal;
  valor: Decimal;
}

export interface ResultadoRetenciones {
  lineas: RetencionCalculada[];
  total: Decimal;
  /**
   * Motivos por los que un concepto ACTIVO no se aplicó. No rompen la venta
   * —una retención de menos se corrige, una venta perdida en el mostrador no—
   * pero se enseñan en la pantalla de configuración y en el chequeo de salud,
   * porque un concepto encendido que nunca retiene es un descuadre silencioso.
   */
  avisos: string[];
}

/** Tipos que el COMPRADOR nos practica y por tanto bajan lo que nos consigna. */
const RETENCIONES_DEL_COMPRADOR: TipoImpuesto[] = [
  TipoImpuesto.RETEFUENTE,
  TipoImpuesto.RETEIVA,
  TipoImpuesto.RETEICA,
];

/**
 * Calcula las retenciones que el cliente nos practica al pagarnos.
 *
 * El problema que resuelve: hasta ahora `factura.retencionTotal` era '0.00'
 * fijo, así que a una constructora se le facturaba $1.000.000 y consignaba
 * $975.000; la cartera quedaba cobrando esos $25.000 para siempre.
 *
 * Reglas de la casa, todas PARAMÉTRICAS (nada de tarifas en el código):
 *
 * - Solo retiene quien está marcado `tercero.agenteRetenedor`. El mostrador
 *   —consumidor final, sin tercero— nunca retiene.
 * - La base es el SUBTOTAL (ya neto de descuentos) salvo en RETEIVA, cuya base
 *   es el IVA facturado. Es la regla colombiana y es lo que hace que reteIVA
 *   del 15 % sea 15 % del impuesto, no del valor de la mercancía.
 * - `baseUvt` es un mínimo: si la venta no lo alcanza, ese concepto no aplica.
 *   Exige tener el UVT del año cargado; si falta, el concepto NO se aplica y
 *   queda el aviso. Inventar un UVT sería peor que no retener.
 * - La AUTORRETENCIÓN no entra aquí: la practica el vendedor sobre sí mismo y
 *   NO baja lo que el cliente paga. Meterla en este total dejaría la cartera
 *   corta. Queda avisada como no soportada.
 */
@Injectable()
export class RetencionesService {
  constructor(private readonly prisma: PrismaService) {}

  async calcular(params: {
    tercero: { id: string; agenteRetenedor: boolean } | null;
    subtotal: Decimal;
    impuestoTotal: Decimal;
    fecha?: Date;
    tx?: Prisma.TransactionClient;
  }): Promise<ResultadoRetenciones> {
    const vacio: ResultadoRetenciones = { lineas: [], total: new Decimal(0), avisos: [] };
    if (!params.tercero?.agenteRetenedor) return vacio;

    const db = params.tx ?? this.prisma;
    const conceptos = await db.conceptoRetencion.findMany({
      where: { activo: true },
      orderBy: { nombre: 'asc' },
    });
    if (!conceptos.length) return vacio;

    const fecha = params.fecha ?? new Date();
    const anio = fecha.getFullYear();
    const uvt = await db.uvt.findUnique({ where: { anio } });
    const valorUvt = uvt ? new Decimal(uvt.valor.toString()) : null;

    const lineas: RetencionCalculada[] = [];
    const avisos: string[] = [];

    for (const c of conceptos) {
      if (!RETENCIONES_DEL_COMPRADOR.includes(c.tipo)) {
        avisos.push(
          `"${c.nombre}" es de tipo ${c.tipo} y no se aplica en la venta: la autorretención la practica la empresa sobre sí misma, no el cliente.`,
        );
        continue;
      }

      const base =
        c.tipo === TipoImpuesto.RETEIVA ? params.impuestoTotal : params.subtotal;
      if (base.lessThanOrEqualTo(0)) continue;

      const baseUvt = new Decimal(c.baseUvt.toString());
      if (baseUvt.greaterThan(0)) {
        if (!valorUvt) {
          avisos.push(
            `"${c.nombre}" exige una base mínima de ${baseUvt.toString()} UVT y no está cargado el UVT de ${anio}: el concepto no se aplicó.`,
          );
          continue;
        }
        if (base.lessThan(baseUvt.times(valorUvt))) continue; // venta por debajo del mínimo
      }

      const tarifa = new Decimal(c.tarifa.toString());
      const valor = base.times(tarifa).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      if (valor.lessThanOrEqualTo(0)) continue;

      lineas.push({ conceptoId: c.id, nombre: c.nombre, tipo: c.tipo, base, tarifa, valor });
    }

    const total = lineas.reduce((acc, l) => acc.plus(l.valor), new Decimal(0));
    return { lineas, total, avisos };
  }

  /**
   * Los avisos SIN una venta de por medio, para la pantalla de configuración y
   * el panel de salud: un concepto encendido que nunca va a retener (le falta
   * el UVT del año, o es una autorretención) tiene que verse antes de que el
   * contador descubra el hueco en la declaración.
   */
  async diagnostico(anio = new Date().getFullYear()): Promise<string[]> {
    const [conceptos, uvt] = await Promise.all([
      this.prisma.conceptoRetencion.findMany({ where: { activo: true } }),
      this.prisma.uvt.findUnique({ where: { anio } }),
    ]);
    const avisos: string[] = [];
    for (const c of conceptos) {
      if (!RETENCIONES_DEL_COMPRADOR.includes(c.tipo)) {
        avisos.push(`"${c.nombre}" (${c.tipo}) está activo pero no se aplica en la venta.`);
        continue;
      }
      if (new Decimal(c.baseUvt.toString()).greaterThan(0) && !uvt) {
        avisos.push(`"${c.nombre}" necesita el UVT de ${anio}, que no está cargado.`);
      }
    }
    return avisos;
  }
}
