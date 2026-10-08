import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TipoImpuesto } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { RetencionesService } from '../ventas/retenciones.service';
import { GuardarConceptoRetencionDto, GuardarUvtDto } from './dto/retenciones.dto';

/** Fila del catálogo tal como la ve la pantalla: la tarifa viaja en porcentaje. */
function aVista(c: {
  id: string;
  tipo: TipoImpuesto;
  nombre: string;
  codigoDian: string | null;
  tarifa: unknown;
  baseUvt: unknown;
  cuentaPuc: string | null;
  activo: boolean;
}) {
  return {
    id: c.id,
    tipo: c.tipo,
    nombre: c.nombre,
    codigoDian: c.codigoDian,
    tarifaPorcentaje: new Decimal(String(c.tarifa)).times(100).toNumber(),
    baseUvt: new Decimal(String(c.baseUvt)).toNumber(),
    cuentaPuc: c.cuentaPuc,
    activo: c.activo,
  };
}

/**
 * Administración del catálogo de retenciones. Lo que se toca aquí cambia lo que
 * se le cobra al cliente en la siguiente venta, así que:
 *
 * - Un concepto NO se borra si ya retuvo en alguna factura: se desactiva. El
 *   histórico tiene que poder explicar de dónde salió cada peso retenido.
 * - Las facturas ya emitidas no se recalculan nunca. La retención se guarda con
 *   su base y su tarifa del día (`factura_retencion`), que es lo que sostiene
 *   el certificado que hay que entregarle al cliente.
 */
@Injectable()
export class RetencionesConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly retenciones: RetencionesService,
  ) {}

  async listar() {
    const [conceptos, uvts, avisos] = await Promise.all([
      this.prisma.conceptoRetencion.findMany({ orderBy: [{ tipo: 'asc' }, { nombre: 'asc' }] }),
      this.prisma.uvt.findMany({ orderBy: { anio: 'desc' } }),
      this.retenciones.diagnostico(),
    ]);
    const usos = await this.prisma.facturaRetencion.groupBy({
      by: ['conceptoId'],
      _count: { _all: true },
    });
    const porConcepto = new Map(usos.map((u) => [u.conceptoId, u._count._all]));

    return {
      conceptos: conceptos.map((c) => ({ ...aVista(c), facturas: porConcepto.get(c.id) ?? 0 })),
      uvt: uvts.map((u) => ({ anio: u.anio, valor: new Decimal(u.valor.toString()).toNumber() })),
      avisos,
    };
  }

  async crear(dto: GuardarConceptoRetencionDto) {
    const creado = await this.prisma.conceptoRetencion.create({
      data: this.datos(dto),
    });
    return aVista(creado);
  }

  async actualizar(id: string, dto: GuardarConceptoRetencionDto) {
    await this.exigirConcepto(id);
    const actualizado = await this.prisma.conceptoRetencion.update({
      where: { id },
      data: this.datos(dto),
    });
    return aVista(actualizado);
  }

  async eliminar(id: string) {
    await this.exigirConcepto(id);
    const usado = await this.prisma.facturaRetencion.count({ where: { conceptoId: id } });
    if (usado > 0) {
      throw new BadRequestException(
        `Este concepto ya retuvo en ${usado} factura${usado === 1 ? '' : 's'}: desactívalo en vez de borrarlo, o el histórico quedaría sin explicación.`,
      );
    }
    await this.prisma.conceptoRetencion.delete({ where: { id } });
    return { ok: true };
  }

  /** El UVT es uno por año: se crea o se pisa. */
  async guardarUvt(dto: GuardarUvtDto) {
    const valor = new Decimal(dto.valor).toFixed(2);
    const fila = await this.prisma.uvt.upsert({
      where: { anio: dto.anio },
      create: { anio: dto.anio, valor },
      update: { valor },
    });
    return { anio: fila.anio, valor: new Decimal(fila.valor.toString()).toNumber() };
  }

  private datos(dto: GuardarConceptoRetencionDto) {
    return {
      tipo: dto.tipo as TipoImpuesto,
      nombre: dto.nombre.trim(),
      codigoDian: dto.codigoDian?.trim() || null,
      // El porcentaje de la pantalla se guarda como fracción, que es lo que
      // multiplica la base en el cálculo.
      tarifa: new Decimal(dto.tarifaPorcentaje).dividedBy(100).toFixed(4),
      baseUvt: new Decimal(dto.baseUvt ?? 0).toFixed(4),
      cuentaPuc: dto.cuentaPuc?.trim() || null,
      activo: dto.activo ?? true,
    };
  }

  private async exigirConcepto(id: string) {
    const existe = await this.prisma.conceptoRetencion.findUnique({ where: { id } });
    if (!existe) throw new NotFoundException('Concepto de retención no encontrado');
    return existe;
  }
}
