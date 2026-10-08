import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma, TipoMovimiento } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';

export interface MovimientoInput {
  productoId: string;
  bodegaId: string;
  tipo: TipoMovimiento;
  /** Cantidad SIEMPRE en UDM base; positiva entra, negativa sale. */
  cantidad: Decimal | number | string;
  costoUnitario?: Decimal | number | string;
  loteId?: string;
  serieId?: string;
  refTipo?: string;
  refId?: string;
  nota?: string;
  usuarioId?: string;
}

const MAX_REINTENTOS = 3;
const ENTRADAS: TipoMovimiento[] = [
  TipoMovimiento.ENTRADA,
  TipoMovimiento.AJUSTE_POSITIVO,
  TipoMovimiento.TRASLADO_ENTRADA,
  TipoMovimiento.DEVOLUCION_CLIENTE,
  TipoMovimiento.LIBERACION_APARTADO,
];

/**
 * Servicio del KARDEX (append-only).
 *
 * Reglas firmes:
 *  - Nunca se hace UPDATE/DELETE de `movimiento_inventario`.
 *  - `saldo_inventario` es una proyección/caché derivada de los movimientos.
 *  - El descuento de stock usa bloqueo optimista (`version`) para evitar
 *    sobreventa de la última unidad entre cajas concurrentes (RF-POS-08).
 *  - Recalcula costo promedio ponderado en cada entrada (RF-COM-02).
 */
@Injectable()
export class KardexService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Registra un movimiento y actualiza la proyección de saldo de forma atómica.
   * Acepta un cliente transaccional para componerse dentro de operaciones mayores
   * (p. ej. facturar = descontar varias líneas + crear factura en una sola tx).
   */
  async registrar(input: MovimientoInput, tx?: Prisma.TransactionClient) {
    const ejecutar = (client: Prisma.TransactionClient) => this.aplicar(input, client);
    if (tx) return ejecutar(tx);
    return this.prisma.$transaction((client) => ejecutar(client));
  }

  private async aplicar(input: MovimientoInput, tx: Prisma.TransactionClient) {
    const cantidad = new Decimal(input.cantidad);
    const esEntrada = ENTRADAS.includes(input.tipo);
    const delta = esEntrada ? cantidad.abs() : cantidad.abs().neg();

    for (let intento = 0; intento < MAX_REINTENTOS; intento++) {
      const saldo = await tx.saldoInventario.findUnique({
        where: { productoId_bodegaId: { productoId: input.productoId, bodegaId: input.bodegaId } },
      });

      const existente = saldo ? new Decimal(saldo.cantidad.toString()) : new Decimal(0);
      const nuevaCantidad = existente.plus(delta);

      if (nuevaCantidad.isNegative()) {
        throw new ConflictException(
          `Stock insuficiente: disponible ${existente.toString()}, requiere ${delta.abs().toString()}`,
        );
      }

      const nuevoCosto = this.calcularCostoPromedio(input, saldo, esEntrada, cantidad);

      // Proyección de saldo con bloqueo optimista. Se intenta PRIMERO: el
      // movimiento solo se escribe si el saldo efectivamente avanzó, para que
      // un reintento por concurrencia no deje movimientos fantasma en el
      // kardex (invariante: saldo.cantidad === Σ movimientos.cantidad).
      if (saldo) {
        const actualizado = await tx.saldoInventario.updateMany({
          where: { id: saldo.id, version: saldo.version },
          data: {
            cantidad: nuevaCantidad.toFixed(4),
            costoPromedio: nuevoCosto.toFixed(4),
            version: { increment: 1 },
          },
        });
        // Conflicto de versión: otra caja modificó el saldo. Reintentar sin
        // haber escrito nada.
        if (actualizado.count !== 1) continue;
      } else {
        await tx.saldoInventario.create({
          data: {
            productoId: input.productoId,
            bodegaId: input.bodegaId,
            cantidad: nuevaCantidad.toFixed(4),
            costoPromedio: nuevoCosto.toFixed(4),
            version: 1,
          },
        });
      }

      // Append-only: el movimiento se crea una sola vez, ya confirmado el saldo.
      return tx.movimientoInventario.create({
        data: {
          productoId: input.productoId,
          bodegaId: input.bodegaId,
          loteId: input.loteId,
          serieId: input.serieId,
          tipo: input.tipo,
          cantidad: delta.toFixed(4),
          costoUnitario: new Decimal(input.costoUnitario ?? 0).toFixed(4),
          refTipo: input.refTipo,
          refId: input.refId,
          nota: input.nota,
          usuarioId: input.usuarioId,
        },
      });
    }

    throw new ConflictException(
      'No se pudo actualizar el stock por concurrencia. Intente nuevamente.',
    );
  }

  /** Costo promedio ponderado: solo se recalcula en entradas con costo. */
  private calcularCostoPromedio(
    input: MovimientoInput,
    saldo: { cantidad: Prisma.Decimal; costoPromedio: Prisma.Decimal } | null,
    esEntrada: boolean,
    cantidad: Decimal,
  ): Decimal {
    const costoActual = saldo ? new Decimal(saldo.costoPromedio.toString()) : new Decimal(0);
    const costoEntrada = new Decimal(input.costoUnitario ?? 0);
    if (!esEntrada || costoEntrada.isZero()) return costoActual;

    const cantActual = saldo ? new Decimal(saldo.cantidad.toString()) : new Decimal(0);
    const cantNueva = cantidad.abs();
    const total = cantActual.plus(cantNueva);
    if (total.isZero()) return costoEntrada;

    return cantActual.times(costoActual).plus(cantNueva.times(costoEntrada)).div(total);
  }

  /** Saldo disponible (proyección) de un producto en una bodega. */
  async saldo(productoId: string, bodegaId: string): Promise<Decimal> {
    const saldo = await this.prisma.saldoInventario.findUnique({
      where: { productoId_bodegaId: { productoId, bodegaId } },
    });
    return saldo ? new Decimal(saldo.cantidad.toString()) : new Decimal(0);
  }

  /**
   * Reconstruye la proyección de saldo desde el kardex (fuente de verdad).
   * Útil para verificación/recuperación: el saldo SIEMPRE debe poder derivarse.
   */
  async reconstruirSaldo(productoId: string, bodegaId: string): Promise<Decimal> {
    const movimientos = await this.prisma.movimientoInventario.findMany({
      where: { productoId, bodegaId },
      select: { cantidad: true },
    });
    return movimientos.reduce((acc, m) => acc.plus(m.cantidad.toString()), new Decimal(0));
  }
}
