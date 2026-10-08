import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EstadoTurnoCaja } from '@ferreteria/db';
import { CajasService } from './cajas.service';

/**
 * Tests del arqueo de caja (control interno anti-fraude, RF-CAJ):
 * teorico = fondoInicial + ventas efectivo − sangrías; diferencia = contado − teorico.
 * Más las guardas de apertura (caja/cajero ocupados, caja asignada) y de cierre.
 */
describe('CajasService', () => {
  function svc(prisma: Record<string, unknown>): CajasService {
    return new CajasService(prisma as never);
  }

  // ── Arqueo ────────────────────────────────────────────────────────────────
  function prismaCierre(turno: unknown, ventasEfectivo: number, sangrias: number) {
    return {
      turnoCaja: {
        findUnique: jest.fn(async () => turno),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 't1', ...data })),
      },
      pagoLinea: { aggregate: jest.fn(async () => ({ _sum: { monto: ventasEfectivo } })) },
      sangria: { aggregate: jest.fn(async () => ({ _sum: { monto: sangrias } })) },
      reciboCaja: { aggregate: jest.fn(async () => ({ _sum: { total: null } })) },
      devolucion: { aggregate: jest.fn(async () => ({ _sum: { montoReembolso: null } })) },
    };
  }
  const turnoAbierto ={ id: 't1', estado: EstadoTurnoCaja.ABIERTO, cajeroId: 'u1', fondoInicial: 200000 };

  it('calcula teórico y diferencia (sobrante)', async () => {
    // 200000 + 150000 − 20000 = 330000; contado 331000 → +1000
    const r = await svc(prismaCierre(turnoAbierto, 150000, 20000)).cerrarTurno('t1', { totalContado: 331000 }, 'u1', false);
    expect(r.resumen.totalTeorico).toBe('330000.00');
    expect(r.resumen.diferencia).toBe('1000.00');
  });

  it('calcula diferencia negativa (faltante)', async () => {
    const r = await svc(prismaCierre(turnoAbierto, 150000, 20000)).cerrarTurno('t1', { totalContado: 325000 }, 'u1', false);
    expect(r.resumen.diferencia).toBe('-5000.00');
  });

  it('cuadra exacto (diferencia 0) sin ventas ni sangrías', async () => {
    const r = await svc(prismaCierre(turnoAbierto, 0, 0)).cerrarTurno('t1', { totalContado: 200000 }, 'u1', false);
    expect(r.resumen.totalTeorico).toBe('200000.00');
    expect(r.resumen.diferencia).toBe('0.00');
  });

  it('no permite cerrar un turno ya cerrado', async () => {
    const prisma = prismaCierre({ ...turnoAbierto, estado: EstadoTurnoCaja.CERRADO }, 0, 0);
    await expect(svc(prisma).cerrarTurno('t1', { totalContado: 0 }, 'u1', false)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('solo el cajero del turno (o un admin) puede cerrarlo', async () => {
    const prisma = prismaCierre(turnoAbierto, 0, 0);
    // otro usuario, no admin → 403
    await expect(svc(prisma).cerrarTurno('t1', { totalContado: 0 }, 'otro', false)).rejects.toBeInstanceOf(ForbiddenException);
    // admin sí puede
    await expect(svc(prisma).cerrarTurno('t1', { totalContado: 0 }, 'otro', true)).resolves.toHaveProperty('resumen');
  });

  // ── Apertura ────────────────────────────────────────────────────────────────
  function prismaApertura(opts: {
    caja?: unknown;
    cajaAsignadaId?: string | null;
    cajaOcupada?: boolean;
    cajeroOcupado?: boolean;
  }) {
    return {
      caja: { findUnique: jest.fn(async () => opts.caja ?? { id: 'c1', activa: true, fondoBase: 200000 }) },
      usuario: { findUnique: jest.fn(async () => ({ cajaAsignadaId: opts.cajaAsignadaId ?? null })) },
      turnoCaja: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.cajaId) return opts.cajaOcupada ? { id: 'tprev' } : null;
          if (where.cajeroId) return opts.cajeroOcupado ? { id: 'tprev' } : null;
          return null;
        }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 't1', ...data, caja: {} })),
      },
    };
  }

  it('abre el turno tomando el fondo de la BASE de la caja (no lo digita la cajera)', async () => {
    const t = await svc(prismaApertura({})).abrirTurno({ cajaId: 'c1' }, 'u1');
    expect(t.fondoInicial).toBe('200000.00'); // heredado de caja.fondoBase
  });

  it('rechaza caja inactiva o inexistente', async () => {
    await expect(svc(prismaApertura({ caja: { id: 'c1', activa: false } })).abrirTurno({ cajaId: 'c1' }, 'u1'))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('un cajero con caja asignada solo puede abrir ESA caja', async () => {
    await expect(svc(prismaApertura({ cajaAsignadaId: 'otra' })).abrirTurno({ cajaId: 'c1' }, 'u1'))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rechaza si la caja ya tiene un turno abierto', async () => {
    await expect(svc(prismaApertura({ cajaOcupada: true })).abrirTurno({ cajaId: 'c1' }, 'u1'))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza si el cajero ya tiene otro turno abierto', async () => {
    await expect(svc(prismaApertura({ cajeroOcupado: true })).abrirTurno({ cajaId: 'c1' }, 'u1'))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});

/**
 * Administración de cajas. La baja es LÓGICA (`activa:false`): borrar la fila
 * dejaría sin dueño los turnos, arqueos y facturas que la referencian. Y nada
 * estructural se toca con un turno abierto encima.
 */
describe('CajasService · administración de cajas', () => {
  function prismaCaja(caja: Record<string, unknown>, bodegaExiste = true) {
    const update = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'c1', ...data }));
    return {
      prisma: {
        caja: { findUnique: jest.fn(async () => caja), update },
        bodega: { findUnique: jest.fn(async () => (bodegaExiste ? { id: 'b2' } : null)) },
      },
      update,
    };
  }
  const libre = { id: 'c1', nombre: 'Caja 1', bodegaId: 'b1', activa: true, turnos: [], cajeros: [] };

  it('edita nombre, sede y base de una caja libre', async () => {
    const { prisma, update } = prismaCaja(libre);
    await new CajasService(prisma as never).actualizarCaja('c1', {
      nombre: 'Caja mostrador',
      bodegaId: 'b2',
      fondoBase: 300000,
    });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { nombre: 'Caja mostrador', bodegaId: 'b2', fondoBase: '300000.00' },
      }),
    );
  });

  it('no mueve de sede una caja con turno abierto', async () => {
    const { prisma } = prismaCaja({ ...libre, turnos: [{ id: 't1' }] });
    await expect(
      new CajasService(prisma as never).actualizarCaja('c1', { bodegaId: 'b2' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('no da de baja una caja con turno abierto (la cajera no podría cerrar su arqueo)', async () => {
    const { prisma } = prismaCaja({ ...libre, turnos: [{ id: 't1' }] });
    await expect(
      new CajasService(prisma as never).actualizarCaja('c1', { activa: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('no da de baja una caja con cajeros asignados, y dice quiénes son', async () => {
    const { prisma } = prismaCaja({ ...libre, cajeros: [{ nombre: 'María G.', email: 'maria@x' }] });
    await expect(
      new CajasService(prisma as never).actualizarCaja('c1', { activa: false }),
    ).rejects.toThrow(/María G\./);
  });

  it('da de baja (NO borra) una caja libre y sin cajeros, y la puede reactivar', async () => {
    const baja = prismaCaja(libre);
    await new CajasService(baja.prisma as never).actualizarCaja('c1', { activa: false });
    expect(baja.update).toHaveBeenCalledWith(expect.objectContaining({ data: { activa: false } }));
    expect((baja.prisma.caja as { delete?: unknown }).delete).toBeUndefined(); // jamás se borra la fila

    // Reactivar no exige nada: la guarda de cajeros solo aplica a la baja.
    const alta = prismaCaja({ ...libre, activa: false, cajeros: [{ nombre: 'María G.', email: 'm@x' }] });
    await new CajasService(alta.prisma as never).actualizarCaja('c1', { activa: true });
    expect(alta.update).toHaveBeenCalledWith(expect.objectContaining({ data: { activa: true } }));
  });

  it('rechaza mover la caja a una sede inexistente', async () => {
    const { prisma } = prismaCaja(libre, false);
    await expect(
      new CajasService(prisma as never).actualizarCaja('c1', { bodegaId: 'b2' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

/**
 * El arqueo debe contar TODO el efectivo que entró por esa caja en ese turno:
 * ventas, recaudo de cartera, sangrías y devoluciones. Si el arqueo ignora un
 * concepto, a la cajera le sale un faltante (o un sobrante) que no es suyo y el
 * control interno pierde sentido.
 */
describe('CajasService · arqueo completo del efectivo del turno', () => {
  interface Mov {
    ventasEfectivo?: number;
    sangrias?: number;
    recaudoCartera?: number;
    devoluciones?: number;
  }

  function prisma(m: Mov) {
    return {
      turnoCaja: {
        findUnique: jest.fn(async () => ({
          id: 't1',
          estado: EstadoTurnoCaja.ABIERTO,
          cajeroId: 'u1',
          fondoInicial: 200000,
        })),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 't1', ...data })),
      },
      pagoLinea: { aggregate: jest.fn(async () => ({ _sum: { monto: m.ventasEfectivo ?? 0 } })) },
      sangria: { aggregate: jest.fn(async () => ({ _sum: { monto: m.sangrias ?? 0 } })) },
      reciboCaja: { aggregate: jest.fn(async () => ({ _sum: { total: m.recaudoCartera ?? 0 } })) },
      devolucion: {
        aggregate: jest.fn(async () => ({ _sum: { montoReembolso: m.devoluciones ?? 0 } })),
      },
    };
  }

  const cerrar = (m: Mov, contado: number) =>
    new CajasService(prisma(m) as never).cerrarTurno('t1', { totalContado: contado }, 'u1', false);

  it('descuenta las sangrías del efectivo teórico', async () => {
    const r = await cerrar({ ventasEfectivo: 150000, sangrias: 20000 }, 330000);
    expect(r.resumen.totalTeorico).toBe('330000.00');
    expect(r.resumen.diferencia).toBe('0.00');
  });

  it('suma el recaudo de cartera cobrado en efectivo durante el turno', async () => {
    // base 200.000 + ventas 100.000 + recaudo 80.000 = 380.000
    const r = await cerrar({ ventasEfectivo: 100000, recaudoCartera: 80000 }, 380000);
    expect(r.resumen.recaudoCartera).toBe('80000.00');
    expect(r.resumen.totalTeorico).toBe('380000.00');
    expect(r.resumen.diferencia).toBe('0.00');
  });

  it('resta el efectivo devuelto al cliente por una devolución', async () => {
    // base 200.000 + ventas 100.000 − devolución 30.000 = 270.000
    const r = await cerrar({ ventasEfectivo: 100000, devoluciones: 30000 }, 270000);
    expect(r.resumen.devoluciones).toBe('30000.00');
    expect(r.resumen.totalTeorico).toBe('270000.00');
    expect(r.resumen.diferencia).toBe('0.00');
  });

  it('a la cajera no le sale faltante si sacó plata y cobró cartera (caso completo)', async () => {
    // 200.000 + 500.000 ventas + 345.000 cartera
    //         − 400.000 sangría − 45.000 devolución = 600.000
    const r = await cerrar(
      {
        ventasEfectivo: 500000,
        recaudoCartera: 345000,
        sangrias: 400000,
        devoluciones: 45000,
      },
      600000,
    );
    expect(r.resumen.totalTeorico).toBe('600000.00');
    expect(r.resumen.diferencia).toBe('0.00');
  });
});
