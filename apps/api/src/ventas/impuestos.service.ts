import { Injectable } from '@nestjs/common';
import { ClasificacionIva, Prisma } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';

export interface ImpuestoLinea {
  impuestoId: string;
  baseGravable: Decimal;
  tarifa: Decimal;
  valor: Decimal;
}

/**
 * Motor de impuestos a nivel de línea (RF-TRIB-05).
 *
 * IVA diferenciado por producto (RF-TRIB-01): la clasificación del producto define
 * la tarifa (19%/5%/exento/excluido). El INC (RF-TRIB-02) se liquida igual cuando aplica.
 * Las retenciones (a nivel documento) se calcularán en su propio servicio (RF-TRIB-04).
 *
 * Resiliente: si el catálogo de impuestos aún no está configurado, la línea queda
 * sin IVA (tarifa 0) en vez de romper la venta. EXCLUIDO no causa; EXENTO causa 0%.
 */
@Injectable()
export class ImpuestosService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Calcula los impuestos de una línea sobre su base gravable (subtotal - descuento).
   * Devuelve [] cuando el producto es excluido o no hay impuesto aplicable.
   */
  async impuestosDeLinea(
    producto: {
      clasificacionIva: ClasificacionIva;
      ivaImpuestoId: string | null;
      incAplica: boolean;
      incImpuestoId: string | null;
    },
    baseGravable: Decimal,
    tx: Prisma.TransactionClient,
  ): Promise<ImpuestoLinea[]> {
    const impuestos: ImpuestoLinea[] = [];

    // ── IVA ──
    if (producto.clasificacionIva !== ClasificacionIva.EXCLUIDO) {
      const iva = await this.resolverIva(producto, tx);
      if (iva) {
        const tarifa = new Decimal(iva.tarifa.toString());
        impuestos.push({
          impuestoId: iva.id,
          baseGravable,
          tarifa,
          valor: baseGravable.times(tarifa),
        });
      }
    }

    // ── INC (impuesto al consumo) ──
    if (producto.incAplica && producto.incImpuestoId) {
      const inc = await tx.impuesto.findUnique({ where: { id: producto.incImpuestoId } });
      if (inc && inc.activo) {
        const tarifa = new Decimal(inc.tarifa.toString());
        impuestos.push({
          impuestoId: inc.id,
          baseGravable,
          tarifa,
          valor: baseGravable.times(tarifa),
        });
      }
    }

    return impuestos;
  }

  /** Resuelve el impuesto de IVA: el asignado al producto o, si no, por clasificación. */
  private async resolverIva(
    producto: { clasificacionIva: ClasificacionIva; ivaImpuestoId: string | null },
    tx: Prisma.TransactionClient,
  ) {
    if (producto.ivaImpuestoId) {
      const asignado = await tx.impuesto.findUnique({ where: { id: producto.ivaImpuestoId } });
      if (asignado && asignado.activo) return asignado;
    }

    const tarifaObjetivo = this.tarifaPorClasificacion(producto.clasificacionIva);
    return tx.impuesto.findFirst({
      where: { tipo: 'IVA', tarifa: tarifaObjetivo, activo: true },
    });
  }

  private tarifaPorClasificacion(clasificacion: ClasificacionIva): Prisma.Decimal {
    switch (clasificacion) {
      case ClasificacionIva.GRAVADO_19:
        return new Prisma.Decimal('0.19');
      case ClasificacionIva.GRAVADO_5:
        return new Prisma.Decimal('0.05');
      case ClasificacionIva.EXENTO:
      case ClasificacionIva.EXCLUIDO:
      default:
        return new Prisma.Decimal('0');
    }
  }
}
