import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EstadoCxC, EstadoFactura } from '@ferreteria/db';
import { CarteraService } from './cartera.service';

/**
 * Tests del recaudo de cartera. Es el camino por el que entra la plata de las
 * ventas a crédito: si imputa mal, el cliente queda debiendo lo que ya pagó
 * (o al revés) y el cupo de crédito lo bloquea sin razón.
 */
describe('CarteraService · recibos de caja', () => {
  interface Cxc {
    id: string;
    facturaId: string;
    terceroId: string;
    monto: string;
    saldo: string;
    estado: EstadoCxC;
    fechaVencimiento: Date;
  }

  const dia = (d: number) => new Date(Date.now() + d * 86_400_000);

  function armar(cuentas: Cxc[], opciones: { turnoAbierto?: boolean } = {}) {
    const estado = new Map(cuentas.map((c) => [c.id, { ...c }]));
    const escrito = {
      recibo: null as Record<string, unknown> | null,
      carteraDecremento: null as unknown,
      facturas: [] as { id: string; estado: EstadoFactura }[],
    };

    const tx = {
      reciboCaja: {
        count: jest.fn(async () => 0),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.recibo = data;
          return { id: 'rc1', ...data };
        }),
      },
      cuentaPorCobrar: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          estado.get(where.id) ?? null,
        ),
        findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: string } }) =>
          estado.get(where.id),
        ),
        updateMany: jest.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string; saldo: { gte: string } };
            data: { saldo: { decrement: string } };
          }) => {
            const c = estado.get(where.id);
            if (!c || Number(c.saldo) < Number(where.saldo.gte)) return { count: 0 };
            c.saldo = String(Number(c.saldo) - Number(data.saldo.decrement));
            return { count: 1 };
          },
        ),
        update: jest.fn(
          async ({ where, data }: { where: { id: string }; data: { estado?: EstadoCxC } }) => {
            const c = estado.get(where.id);
            if (c && data.estado) c.estado = data.estado;
            return c;
          },
        ),
      },
      tercero: {
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.carteraDecremento = data.saldoCartera;
          return data;
        }),
      },
      factura: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
          id: where.id,
          estado: EstadoFactura.CREDITO,
        })),
        update: jest.fn(
          async ({ where, data }: { where: { id: string }; data: { estado: EstadoFactura } }) => {
            escrito.facturas.push({ id: where.id, estado: data.estado });
            return data;
          },
        ),
      },
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(tx)),
      tercero: { findUnique: jest.fn(async () => ({ id: 'cli1', nombre: 'Constructora' })) },
      turnoCaja: {
        findFirst: jest.fn(async () => (opciones.turnoAbierto ? { id: 'turno1' } : null)),
      },
      cuentaPorCobrar: {
        findMany: jest.fn(async () =>
          [...estado.values()]
            .filter((c) => Number(c.saldo) > 0 && c.estado !== EstadoCxC.PAGADA)
            .sort((a, b) => a.fechaVencimiento.getTime() - b.fechaVencimiento.getTime()),
        ),
      },
      reciboCaja: {
        findUnique: jest.fn(async () => ({
          id: 'rc1',
          numero: 'RC-000001',
          total: escrito.recibo?.total ?? '0',
          metodo: escrito.recibo?.metodo ?? 'EFECTIVO',
          referencia: null,
          creadoEn: new Date(),
          tercero: { id: 'cli1', nombre: 'Constructora', documento: '900', telefono: null, email: null },
          turnoCaja: null,
          abonos: [],
        })),
      },
    };

    return { servicio: new CarteraService(prisma as never), estado, escrito, prisma };
  }

  const vieja: Cxc = {
    id: 'cxc-vieja', facturaId: 'f1', terceroId: 'cli1',
    monto: '100000', saldo: '100000', estado: EstadoCxC.PENDIENTE, fechaVencimiento: dia(-40),
  };
  const nueva: Cxc = {
    id: 'cxc-nueva', facturaId: 'f2', terceroId: 'cli1',
    monto: '50000', saldo: '50000', estado: EstadoCxC.PENDIENTE, fechaVencimiento: dia(10),
  };

  it('imputa FIFO: paga primero la factura más vencida', async () => {
    const { servicio, estado } = armar([vieja, nueva]);
    await servicio.crearRecibo(
      { terceroId: 'cli1', metodo: 'TRANSFERENCIA', monto: 120000 },
      'u1',
    );
    expect(estado.get('cxc-vieja')!.saldo).toBe('0');
    expect(estado.get('cxc-vieja')!.estado).toBe(EstadoCxC.PAGADA);
    // el excedente cae en la siguiente
    expect(estado.get('cxc-nueva')!.saldo).toBe('30000');
    expect(estado.get('cxc-nueva')!.estado).toBe(EstadoCxC.PARCIAL);
  });

  it('baja el saldo global de cartera del cliente por el total recibido', async () => {
    const { servicio, escrito } = armar([vieja]);
    await servicio.crearRecibo({ terceroId: 'cli1', metodo: 'TRANSFERENCIA', monto: 60000 }, 'u1');
    expect(escrito.carteraDecremento).toEqual({ decrement: '60000.00' });
  });

  it('deja la factura PAGADA cuando se salda su cuenta', async () => {
    const { servicio, escrito } = armar([vieja]);
    await servicio.crearRecibo({ terceroId: 'cli1', metodo: 'TRANSFERENCIA', monto: 100000 }, 'u1');
    expect(escrito.facturas).toContainEqual({ id: 'f1', estado: EstadoFactura.PAGADA });
  });

  it('deja la factura PARCIAL con un abono incompleto', async () => {
    const { servicio, escrito } = armar([vieja]);
    await servicio.crearRecibo({ terceroId: 'cli1', metodo: 'TRANSFERENCIA', monto: 30000 }, 'u1');
    expect(escrito.facturas).toContainEqual({ id: 'f1', estado: EstadoFactura.PARCIAL });
  });

  it('rechaza cobrar más de lo que el cliente debe', async () => {
    const { servicio } = armar([vieja, nueva]);
    await expect(
      servicio.crearRecibo({ terceroId: 'cli1', metodo: 'TRANSFERENCIA', monto: 200000 }, 'u1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza un abono dirigido que supera el saldo de esa factura', async () => {
    const { servicio } = armar([vieja]);
    await expect(
      servicio.crearRecibo(
        {
          terceroId: 'cli1',
          metodo: 'TRANSFERENCIA',
          abonos: [{ cxcId: 'cxc-vieja', monto: 150000 }],
        },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza si la imputación dirigida no cuadra con el monto recibido', async () => {
    const { servicio } = armar([vieja]);
    await expect(
      servicio.crearRecibo(
        {
          terceroId: 'cli1',
          metodo: 'TRANSFERENCIA',
          monto: 50000,
          abonos: [{ cxcId: 'cxc-vieja', monto: 40000 }],
        },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('exige turno de caja abierto para recibir efectivo (si no, el arqueo descuadra)', async () => {
    const { servicio } = armar([vieja], { turnoAbierto: false });
    await expect(
      servicio.crearRecibo({ terceroId: 'cli1', metodo: 'EFECTIVO', monto: 10000 }, 'u1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('liga el recibo en efectivo al turno abierto del cajero', async () => {
    const { servicio, escrito } = armar([vieja], { turnoAbierto: true });
    await servicio.crearRecibo({ terceroId: 'cli1', metodo: 'EFECTIVO', monto: 10000 }, 'u1');
    expect(escrito.recibo?.turnoCajaId).toBe('turno1');
  });

  it('no permite abonar a una cuenta ya pagada', async () => {
    const pagada: Cxc = { ...vieja, saldo: '0', estado: EstadoCxC.PAGADA };
    const { servicio } = armar([pagada]);
    await expect(
      servicio.crearRecibo(
        { terceroId: 'cli1', metodo: 'TRANSFERENCIA', abonos: [{ cxcId: 'cxc-vieja', monto: 100 }] },
        'u1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('falla si el cliente no existe', async () => {
    const { servicio, prisma } = armar([vieja]);
    (prisma.tercero.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(
      servicio.crearRecibo({ terceroId: 'x', metodo: 'TRANSFERENCIA', monto: 1000 }, 'u1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
