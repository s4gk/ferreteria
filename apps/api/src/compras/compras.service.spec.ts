import { BadRequestException } from '@nestjs/common';
import { EstadoOrdenCompra } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { ComprasService } from './compras.service';

/**
 * Tests de COMPRAS (RF-COM). Lo crítico aquí es el COSTO: cada recepción entra
 * al kardex con el flete/descuento ya prorrateado (default §5), porque ese costo
 * es el que después define el margen de toda venta. Un error aquí contamina la
 * rentabilidad de todo el catálogo.
 */
describe('ComprasService · recepción y costeo', () => {
  interface Opts {
    lineas?: Array<{ id: string; productoId: string; udmId: string; cantidad: string; cantidadRecibida: string; costoUnitario: string }>;
    estado?: EstadoOrdenCompra;
    factorUdm?: string;
    /** Trazabilidad del producto de la línea (lote/serie). */
    producto?: { manejaLote?: boolean; manejaSerie?: boolean };
    /** Series que ya existen en la BD con ese número. */
    seriesExistentes?: Array<{ numeroserie: string }>;
  }

  function armar(o: Opts = {}) {
    const orden = {
      id: 'oc1',
      bodegaId: 'b1',
      estado: o.estado ?? EstadoOrdenCompra.EMITIDA,
      proveedorId: 'prov1',
      lineas: o.lineas ?? [
        { id: 'l1', productoId: 'p1', udmId: 'u-pack', cantidad: '2', cantidadRecibida: '0', costoUnitario: '45000' },
      ],
    };

    const escrito = {
      kardex: [] as Record<string, unknown>[],
      recepcionLineas: [] as Record<string, unknown>[],
      cxp: null as Record<string, unknown> | null,
      ordenEstado: null as unknown,
      incrementos: [] as unknown[],
      lotes: [] as Record<string, unknown>[],
      series: [] as Record<string, unknown>[],
    };

    // Estado mutable de lo recibido, para calcular PARCIAL vs RECIBIDA.
    const recibido = new Map(orden.lineas.map((l) => [l.id, new Decimal(l.cantidadRecibida)]));

    const tx = {
      recepcion: { create: jest.fn(async () => ({ id: 'rec1' })) },
      recepcionLinea: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.recepcionLineas.push(data);
          return data;
        }),
      },
      ordenCompraLinea: {
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const inc = (data.cantidadRecibida as { increment: unknown }).increment;
          escrito.incrementos.push(inc);
          recibido.set(where.id, recibido.get(where.id)!.plus(String(inc)));
          return {};
        }),
        findMany: jest.fn(async () =>
          orden.lineas.map((l) => ({ ...l, cantidadRecibida: recibido.get(l.id)!.toString() })),
        ),
      },
      ordenCompra: {
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.ordenEstado = data.estado;
          return {};
        }),
      },
      cuentaPorPagar: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.cxp = data;
          return { id: 'cxp1' };
        }),
      },
      lote: {
        findUnique: jest.fn(async () => null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.lotes.push(data);
          return { id: 'lote-nuevo' };
        }),
        update: jest.fn(async () => ({})),
      },
      serie: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.series.push(data);
          return { id: `serie-${escrito.series.length}` };
        }),
      },
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(tx)),
      ordenCompra: { findUnique: jest.fn(async () => orden) },
      productoUdm: { findUnique: jest.fn(async () => ({ factor: o.factorUdm ?? '50' })) },
      recepcion: { findUnique: jest.fn(async () => ({ id: 'rec1', lineas: escrito.recepcionLineas })) },
      producto: {
        findMany: jest.fn(async () =>
          orden.lineas.map((l) => ({
            id: l.productoId,
            nombre: 'Producto',
            manejaLote: o.producto?.manejaLote ?? false,
            manejaSerie: o.producto?.manejaSerie ?? false,
          })),
        ),
      },
      lote: { findUnique: jest.fn(async () => ({ id: 'lote-1', productoId: 'p1' })) },
      serie: { findMany: jest.fn(async () => o.seriesExistentes ?? []) },
    };

    const kardex = {
      registrar: jest.fn(async (mov: Record<string, unknown>) => {
        escrito.kardex.push(mov);
        return { id: 'm1' };
      }),
    };

    return { servicio: new ComprasService(prisma as never, kardex as never), escrito, prisma };
  }

  it('convierte la UDM de compra a UDM base en el kardex (2 packs × 50 = 100 unidades)', async () => {
    const { servicio, escrito } = armar();
    await servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }] } as never);

    expect(new Decimal(String(escrito.kardex[0]!.cantidad)).toNumber()).toBe(100);
    expect(escrito.kardex[0]!.tipo).toBe('ENTRADA');
    expect(escrito.kardex[0]!.bodegaId).toBe('b1');
  });

  it('prorratea el FLETE dentro del costo unitario base (default §5)', async () => {
    const { servicio, escrito } = armar();
    // bruto 2 × 45.000 = 90.000; flete 10.000 → neto 100.000 sobre 100 unidades base
    await servicio.recibir('oc1', {
      lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }],
      flete: 10000,
    } as never);

    expect(new Decimal(String(escrito.kardex[0]!.costoUnitario)).toNumber()).toBe(1000);
  });

  it('prorratea el DESCUENTO bajando el costo unitario', async () => {
    const { servicio, escrito } = armar();
    // bruto 90.000 − 18.000 = 72.000 sobre 100 unidades → 720
    await servicio.recibir('oc1', {
      lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }],
      descuento: 18000,
    } as never);

    expect(new Decimal(String(escrito.kardex[0]!.costoUnitario)).toNumber()).toBe(720);
  });

  it('rechaza un descuento mayor al valor de la recepción', async () => {
    const { servicio } = armar();
    await expect(
      servicio.recibir('oc1', {
        lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }],
        descuento: 999999,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza recibir más de lo pendiente (sobre-recepción)', async () => {
    const { servicio } = armar({
      lineas: [{ id: 'l1', productoId: 'p1', udmId: 'u', cantidad: '2', cantidadRecibida: '1', costoUnitario: '45000' }],
    });
    await expect(
      servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }] } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza una línea que no pertenece a la orden', async () => {
    const { servicio } = armar();
    await expect(
      servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'ajena', cantidad: 1 }] } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('deja la orden PARCIAL si queda saldo pendiente', async () => {
    const { servicio, escrito } = armar();
    await servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'l1', cantidad: 1 }] } as never);
    expect(escrito.ordenEstado).toBe(EstadoOrdenCompra.PARCIAL);
  });

  it('marca la orden RECIBIDA cuando llega todo lo pedido', async () => {
    const { servicio, escrito } = armar();
    await servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }] } as never);
    expect(escrito.ordenEstado).toBe(EstadoOrdenCompra.RECIBIDA);
  });

  it('no permite recibir sobre una orden ya recibida o anulada', async () => {
    for (const estado of [EstadoOrdenCompra.RECIBIDA, EstadoOrdenCompra.ANULADA]) {
      const { servicio } = armar({ estado });
      await expect(
        servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'l1', cantidad: 1 }] } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('genera la cuenta por pagar por el NETO cuando la compra es a crédito', async () => {
    const { servicio, escrito } = armar();
    await servicio.recibir('oc1', {
      lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }],
      flete: 10000,
      generarCxP: true,
      diasPlazo: 30,
    } as never);

    expect(escrito.cxp).not.toBeNull();
    expect(new Decimal(String(escrito.cxp!.monto)).toNumber()).toBe(100000);
    expect(new Decimal(String(escrito.cxp!.saldo)).toNumber()).toBe(100000);
  });

  it('no genera cuenta por pagar en una compra de contado', async () => {
    const { servicio, escrito } = armar();
    await servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2 }] } as never);
    expect(escrito.cxp).toBeNull();
  });

  // ── Trazabilidad: lote y serie entran CON la mercancía ──

  it('exige el lote si el producto lo maneja', async () => {
    const { servicio } = armar({ producto: { manejaLote: true } });
    await expect(
      servicio.recibir('oc1', { lineas: [{ ordenCompraLineaId: 'l1', cantidad: 1 }] } as never),
    ).rejects.toThrow(/maneja lotes/);
  });

  it('abre el lote nuevo y lo lleva al kardex y a la línea de recepción', async () => {
    const { servicio, escrito } = armar({ producto: { manejaLote: true } });
    await servicio.recibir('oc1', {
      lineas: [
        { ordenCompraLineaId: 'l1', cantidad: 1, lote: { codigo: 'L-2026-08', fechaVencimiento: '2027-01-31' } },
      ],
    } as never);

    expect(escrito.lotes[0]!.codigo).toBe('L-2026-08');
    expect(escrito.kardex[0]!.loteId).toBe('lote-nuevo');
    expect(escrito.recepcionLineas[0]!.loteId).toBe('lote-nuevo');
  });

  it('rechaza indicar lote a un producto que no lo maneja', async () => {
    const { servicio } = armar();
    await expect(
      servicio.recibir('oc1', {
        lineas: [{ ordenCompraLineaId: 'l1', cantidad: 1, lote: { codigo: 'X' } }],
      } as never),
    ).rejects.toThrow(/no maneja lotes/);
  });

  it('exige un número de serie por unidad recibida', async () => {
    const { servicio } = armar({ producto: { manejaSerie: true }, factorUdm: '1' });
    await expect(
      servicio.recibir('oc1', {
        lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2, serieNumeros: ['S1'] }],
      } as never),
    ).rejects.toThrow(/números de serie/);
  });

  it('crea una serie por unidad y un movimiento de kardex por cada una', async () => {
    const { servicio, escrito } = armar({ producto: { manejaSerie: true }, factorUdm: '1' });
    await servicio.recibir('oc1', {
      lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2, serieNumeros: ['S1', 'S2'] }],
    } as never);

    expect(escrito.series.map((s) => s.numeroserie)).toEqual(['S1', 'S2']);
    expect(escrito.series.every((s) => s.estado === 'DISPONIBLE')).toBe(true);
    expect(escrito.kardex).toHaveLength(2);
    expect(escrito.kardex.every((m) => Number(m.cantidad) === 1)).toBe(true);
    // El costo por unidad es el mismo que si hubiera entrado en un solo movimiento.
    expect(new Decimal(String(escrito.kardex[0]!.costoUnitario)).toNumber()).toBe(45000);
  });

  it('rechaza números de serie repetidos en la misma entrega', async () => {
    const { servicio } = armar({ producto: { manejaSerie: true }, factorUdm: '1' });
    await expect(
      servicio.recibir('oc1', {
        lineas: [{ ordenCompraLineaId: 'l1', cantidad: 2, serieNumeros: ['S1', 'S1'] }],
      } as never),
    ).rejects.toThrow(/repetidos/);
  });

  it('rechaza una serie que ya existe en el sistema', async () => {
    const { servicio } = armar({
      producto: { manejaSerie: true },
      factorUdm: '1',
      seriesExistentes: [{ numeroserie: 'S1' }],
    });
    await expect(
      servicio.recibir('oc1', {
        lineas: [{ ordenCompraLineaId: 'l1', cantidad: 1, serieNumeros: ['S1'] }],
      } as never),
    ).rejects.toThrow(/ya están registradas/);
  });
});
