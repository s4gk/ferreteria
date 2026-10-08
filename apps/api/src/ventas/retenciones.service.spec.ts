import Decimal from 'decimal.js';
import { RetencionesService } from './retenciones.service';

/**
 * Retenciones que el comprador nos practica. Lo que se prueba aquí es lo que
 * antes NO existía: hasta ahora `retencionTotal` era '0.00' fijo.
 */
describe('RetencionesService', () => {
  const AGENTE = { id: 't1', agenteRetenedor: true };
  const MOSTRADOR = { id: 't2', agenteRetenedor: false };

  function armar(o: { conceptos?: Array<Record<string, unknown>>; uvt?: string | null } = {}) {
    const prisma = {
      conceptoRetencion: { findMany: jest.fn(async () => o.conceptos ?? []) },
      uvt: {
        findUnique: jest.fn(async () => (o.uvt != null ? { anio: 2026, valor: o.uvt } : null)),
      },
      facturaRetencion: { groupBy: jest.fn(async () => []) },
    };
    return { servicio: new RetencionesService(prisma as never), prisma };
  }

  const RETEFUENTE = {
    id: 'c1',
    tipo: 'RETEFUENTE',
    nombre: 'Compras generales',
    tarifa: '0.0250',
    baseUvt: '0',
    activo: true,
  };
  const RETEIVA = {
    id: 'c2',
    tipo: 'RETEIVA',
    nombre: 'ReteIVA 15%',
    tarifa: '0.1500',
    baseUvt: '0',
    activo: true,
  };

  const venta = { subtotal: new Decimal('1000000'), impuestoTotal: new Decimal('190000') };

  it('no retiene sin cliente: el mostrador es consumidor final', async () => {
    const { servicio } = armar({ conceptos: [RETEFUENTE] });
    const r = await servicio.calcular({ tercero: null, ...venta });
    expect(r.total.toFixed(2)).toBe('0.00');
    expect(r.lineas).toHaveLength(0);
  });

  it('no retiene a un cliente que no es agente retenedor', async () => {
    const { servicio } = armar({ conceptos: [RETEFUENTE] });
    const r = await servicio.calcular({ tercero: MOSTRADOR, ...venta });
    expect(r.total.toFixed(2)).toBe('0.00');
  });

  it('RETEFUENTE va sobre el subtotal, no sobre el total', async () => {
    const { servicio } = armar({ conceptos: [RETEFUENTE] });
    const r = await servicio.calcular({ tercero: AGENTE, ...venta });
    // 2,5 % de 1.000.000 = 25.000 (y NO 2,5 % de 1.190.000 = 29.750)
    expect(r.total.toFixed(2)).toBe('25000.00');
    expect(r.lineas[0]!.base.toFixed(2)).toBe('1000000.00');
  });

  it('RETEIVA va sobre el IVA facturado', async () => {
    const { servicio } = armar({ conceptos: [RETEIVA] });
    const r = await servicio.calcular({ tercero: AGENTE, ...venta });
    // 15 % de 190.000 = 28.500
    expect(r.total.toFixed(2)).toBe('28500.00');
    expect(r.lineas[0]!.base.toFixed(2)).toBe('190000.00');
  });

  it('suma varios conceptos en la misma venta', async () => {
    const { servicio } = armar({ conceptos: [RETEFUENTE, RETEIVA] });
    const r = await servicio.calcular({ tercero: AGENTE, ...venta });
    expect(r.lineas).toHaveLength(2);
    expect(r.total.toFixed(2)).toBe('53500.00');
  });

  it('solo pide conceptos ACTIVOS al catálogo', async () => {
    const { servicio, prisma } = armar({ conceptos: [RETEFUENTE] });
    await servicio.calcular({ tercero: AGENTE, ...venta });
    expect(prisma.conceptoRetencion.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { activo: true } }),
    );
  });

  describe('base mínima en UVT', () => {
    const conBase = { ...RETEFUENTE, baseUvt: '27' };
    const UVT = '49799'; // 27 UVT ≈ 1.344.573

    it('no aplica si la venta no alcanza el mínimo', async () => {
      const { servicio } = armar({ conceptos: [conBase], uvt: UVT });
      const r = await servicio.calcular({ tercero: AGENTE, ...venta });
      expect(r.total.toFixed(2)).toBe('0.00');
      expect(r.avisos).toHaveLength(0); // no aplicar por monto es normal, no un aviso
    });

    it('aplica en cuanto la venta pasa el mínimo', async () => {
      const { servicio } = armar({ conceptos: [conBase], uvt: UVT });
      const r = await servicio.calcular({
        tercero: AGENTE,
        subtotal: new Decimal('2000000'),
        impuestoTotal: new Decimal('380000'),
      });
      expect(r.total.toFixed(2)).toBe('50000.00');
    });

    it('sin UVT del año NO retiene, y lo avisa: inventar el UVT sería peor', async () => {
      const { servicio } = armar({ conceptos: [conBase], uvt: null });
      const r = await servicio.calcular({
        tercero: AGENTE,
        subtotal: new Decimal('2000000'),
        impuestoTotal: new Decimal('380000'),
      });
      expect(r.total.toFixed(2)).toBe('0.00');
      expect(r.avisos.join(' ')).toMatch(/UVT/);
    });
  });

  it('la autorretención no baja lo que paga el cliente: se avisa y no se aplica', async () => {
    const auto = { ...RETEFUENTE, id: 'c9', tipo: 'AUTORRETENCION', nombre: 'Autorretención renta' };
    const { servicio } = armar({ conceptos: [auto] });
    const r = await servicio.calcular({ tercero: AGENTE, ...venta });
    expect(r.total.toFixed(2)).toBe('0.00');
    expect(r.avisos.join(' ')).toMatch(/autorretención/i);
  });

  it('redondea cada retención a dos decimales', async () => {
    const { servicio } = armar({ conceptos: [{ ...RETEFUENTE, tarifa: '0.0350' }] });
    const r = await servicio.calcular({
      tercero: AGENTE,
      subtotal: new Decimal('333333.33'),
      impuestoTotal: new Decimal('0'),
    });
    expect(r.total.toFixed(2)).toBe('11666.67');
  });

  it('no retiene sobre una base en cero (venta de solo servicios exentos)', async () => {
    const { servicio } = armar({ conceptos: [RETEIVA] });
    const r = await servicio.calcular({
      tercero: AGENTE,
      subtotal: new Decimal('100000'),
      impuestoTotal: new Decimal('0'),
    });
    expect(r.total.toFixed(2)).toBe('0.00');
  });
});
