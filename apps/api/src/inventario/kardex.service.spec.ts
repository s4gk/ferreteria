import { ConflictException } from '@nestjs/common';
import { TipoMovimiento } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { KardexService } from './kardex.service';

/**
 * Tests del kardex: append-only, proyección de saldo, costo promedio ponderado
 * y bloqueo optimista anti-sobreventa (RF-INV-03 / RF-COM-02 / RF-POS-08).
 */
describe('KardexService', () => {
  /** Crea un cliente Prisma transaccional simulado con un saldo en memoria. */
  function fakeTx(estado: {
    saldo?: { id: string; cantidad: string; costoPromedio: string; version: number };
    // fuerza N conflictos de versión antes de aceptar el update
    conflictosRestantes?: number;
  }) {
    const movimientos: unknown[] = [];
    const tx = {
      saldoInventario: {
        findUnique: jest.fn(async () => estado.saldo ?? null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          estado.saldo = {
            id: 's1',
            cantidad: String(data.cantidad),
            costoPromedio: String(data.costoPromedio),
            version: 1,
          };
          return estado.saldo;
        }),
        updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          if ((estado.conflictosRestantes ?? 0) > 0) {
            estado.conflictosRestantes!--;
            // simula que otra transacción cambió la versión
            estado.saldo!.version++;
            return { count: 0 };
          }
          estado.saldo!.cantidad = String(data.cantidad);
          estado.saldo!.costoPromedio = String(data.costoPromedio);
          estado.saldo!.version++;
          return { count: 1 };
        }),
      },
      movimientoInventario: {
        create: jest.fn(async ({ data }: { data: unknown }) => {
          movimientos.push(data);
          return data;
        }),
      },
    };
    return { tx, movimientos };
  }

  function servicio(): KardexService {
    return new KardexService({} as never);
  }

  it('recalcula el costo promedio ponderado en una entrada', async () => {
    const { tx } = fakeTx({
      saldo: { id: 's1', cantidad: '100', costoPromedio: '80', version: 1 },
    });
    await servicio().registrar(
      {
        productoId: 'p1',
        bodegaId: 'b1',
        tipo: TipoMovimiento.ENTRADA,
        cantidad: 100,
        costoUnitario: 120,
      },
      tx as never,
    );
    // (100*80 + 100*120) / 200 = 100
    const data = tx.saldoInventario.updateMany.mock.calls[0]![0]!.data as {
      costoPromedio: string;
      cantidad: string;
    };
    expect(new Decimal(data.costoPromedio).toNumber()).toBe(100);
    expect(new Decimal(data.cantidad).toNumber()).toBe(200);
  });

  it('rechaza una salida sin stock suficiente', async () => {
    const { tx } = fakeTx({ saldo: { id: 's1', cantidad: '5', costoPromedio: '80', version: 1 } });
    await expect(
      servicio().registrar(
        { productoId: 'p1', bodegaId: 'b1', tipo: TipoMovimiento.SALIDA, cantidad: 10 },
        tx as never,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reintenta ante conflicto de versión (concurrencia) y finalmente persiste', async () => {
    const { tx } = fakeTx({
      saldo: { id: 's1', cantidad: '10', costoPromedio: '80', version: 1 },
      conflictosRestantes: 1,
    });
    await servicio().registrar(
      { productoId: 'p1', bodegaId: 'b1', tipo: TipoMovimiento.SALIDA, cantidad: 1 },
      tx as never,
    );
    expect(tx.saldoInventario.updateMany).toHaveBeenCalledTimes(2); // 1 conflicto + 1 éxito
  });

  it('agota los reintentos y lanza conflicto si la concurrencia persiste', async () => {
    const { tx } = fakeTx({
      saldo: { id: 's1', cantidad: '10', costoPromedio: '80', version: 1 },
      conflictosRestantes: 99,
    });
    await expect(
      servicio().registrar(
        { productoId: 'p1', bodegaId: 'b1', tipo: TipoMovimiento.SALIDA, cantidad: 1 },
        tx as never,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
