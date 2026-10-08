import { TipoMovimiento } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { KardexService } from './kardex.service';

/**
 * Invariante DURA del kardex: es append-only y `saldo_inventario` es una
 * PROYECCIÓN derivable. Es decir, para todo producto/bodega:
 *
 *     saldo.cantidad === Σ movimiento_inventario.cantidad
 *
 * Si esto se rompe, el inventario deja de ser auditable (y el costo promedio,
 * el margen y la toma física quedan mintiendo). Aquí se prueba justamente bajo
 * el camino de reintento por bloqueo optimista, que es el único que escribe
 * más de una vez dentro de la misma operación.
 */
describe('KardexService · invariante saldo = Σ movimientos', () => {
  function fakeTx(saldoInicial: string, conflictos: number) {
    const estado = {
      saldo: { id: 's1', cantidad: saldoInicial, costoPromedio: '100', version: 1 },
      conflictosRestantes: conflictos,
    };
    const movimientos: { cantidad: string }[] = [];
    const tx = {
      saldoInventario: {
        findUnique: jest.fn(async () => estado.saldo),
        create: jest.fn(async () => estado.saldo),
        updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          if (estado.conflictosRestantes > 0) {
            estado.conflictosRestantes--;
            estado.saldo.version++; // otra caja tocó el saldo
            return { count: 0 };
          }
          estado.saldo.cantidad = String(data.cantidad);
          estado.saldo.version++;
          return { count: 1 };
        }),
      },
      movimientoInventario: {
        create: jest.fn(async ({ data }: { data: { cantidad: string } }) => {
          movimientos.push(data);
          return data;
        }),
      },
    };
    return { tx, movimientos, estado };
  }

  it('sin concurrencia: el saldo es exactamente la suma de los movimientos', async () => {
    const { tx, movimientos, estado } = fakeTx('10', 0);
    await new KardexService({} as never).registrar(
      { productoId: 'p1', bodegaId: 'b1', tipo: TipoMovimiento.SALIDA, cantidad: 3 },
      tx as never,
    );
    const suma = movimientos.reduce((a, m) => a.plus(m.cantidad), new Decimal(10));
    expect(suma.toNumber()).toBe(new Decimal(estado.saldo.cantidad).toNumber());
  });

  it('CON conflicto de versión: no debe quedar ningún movimiento fantasma en el kardex', async () => {
    const { tx, movimientos, estado } = fakeTx('10', 1);
    await new KardexService({} as never).registrar(
      { productoId: 'p1', bodegaId: 'b1', tipo: TipoMovimiento.SALIDA, cantidad: 3 },
      tx as never,
    );

    // El saldo terminó en 7 (10 − 3): un solo descuento efectivo.
    expect(new Decimal(estado.saldo.cantidad).toNumber()).toBe(7);
    // Por tanto el kardex debe tener UN solo movimiento de −3.
    expect(movimientos).toHaveLength(1);

    const suma = movimientos.reduce((a, m) => a.plus(m.cantidad), new Decimal(10));
    expect(suma.toNumber()).toBe(new Decimal(estado.saldo.cantidad).toNumber());
  });

  it('con varios reintentos el kardex sigue cuadrando con el saldo', async () => {
    const { tx, movimientos, estado } = fakeTx('100', 2);
    await new KardexService({} as never).registrar(
      { productoId: 'p1', bodegaId: 'b1', tipo: TipoMovimiento.ENTRADA, cantidad: 25, costoUnitario: 100 },
      tx as never,
    );
    const suma = movimientos.reduce((a, m) => a.plus(m.cantidad), new Decimal(100));
    expect(suma.toNumber()).toBe(new Decimal(estado.saldo.cantidad).toNumber());
  });
});
