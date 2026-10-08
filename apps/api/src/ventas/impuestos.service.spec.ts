import Decimal from 'decimal.js';
import { ClasificacionIva } from '@ferreteria/db';
import { ImpuestosService } from './impuestos.service';

/**
 * Tests del motor de impuestos por línea (RF-TRIB-01/02/05).
 * IVA diferenciado por clasificación; excluido no causa; exento causa 0%.
 */
describe('ImpuestosService', () => {
  /** tx falso con un catálogo de impuestos en memoria. */
  function fakeTx(catalogo: Array<{ id: string; tipo: string; tarifa: string; activo: boolean }>) {
    return {
      impuesto: {
        findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
          catalogo.find((i) => i.id === where.id) ?? null,
        ),
        findFirst: jest.fn(async ({ where }: { where: { tipo: string; tarifa: unknown } }) =>
          catalogo.find(
            (i) => i.tipo === where.tipo && new Decimal(i.tarifa).equals(new Decimal(String(where.tarifa))) && i.activo,
          ) ?? null,
        ),
      },
    } as never;
  }

  const service = new ImpuestosService({} as never);
  const IVA19 = { id: 'iva-19', tipo: 'IVA', tarifa: '0.19', activo: true };
  const IVA5 = { id: 'iva-5', tipo: 'IVA', tarifa: '0.05', activo: true };
  const INC8 = { id: 'inc-8', tipo: 'INC', tarifa: '0.08', activo: true };

  it('GRAVADO_19 → IVA del 19% sobre la base', async () => {
    const r = await service.impuestosDeLinea(
      { clasificacionIva: ClasificacionIva.GRAVADO_19, ivaImpuestoId: null, incAplica: false, incImpuestoId: null },
      new Decimal(10000),
      fakeTx([IVA19, IVA5]),
    );
    expect(r).toHaveLength(1);
    expect(r[0]!.impuestoId).toBe('iva-19');
    expect(r[0]!.valor.toFixed(2)).toBe('1900.00');
  });

  it('GRAVADO_5 → resuelve la tarifa del 5%', async () => {
    const r = await service.impuestosDeLinea(
      { clasificacionIva: ClasificacionIva.GRAVADO_5, ivaImpuestoId: null, incAplica: false, incImpuestoId: null },
      new Decimal(10000),
      fakeTx([IVA19, IVA5]),
    );
    expect(r[0]!.impuestoId).toBe('iva-5');
    expect(r[0]!.valor.toFixed(2)).toBe('500.00');
  });

  it('EXCLUIDO → no causa IVA', async () => {
    const r = await service.impuestosDeLinea(
      { clasificacionIva: ClasificacionIva.EXCLUIDO, ivaImpuestoId: null, incAplica: false, incImpuestoId: null },
      new Decimal(10000),
      fakeTx([IVA19]),
    );
    expect(r).toHaveLength(0);
  });

  it('ivaImpuestoId asignado tiene prioridad sobre la clasificación', async () => {
    const r = await service.impuestosDeLinea(
      { clasificacionIva: ClasificacionIva.GRAVADO_19, ivaImpuestoId: 'iva-5', incAplica: false, incImpuestoId: null },
      new Decimal(10000),
      fakeTx([IVA19, IVA5]),
    );
    expect(r[0]!.impuestoId).toBe('iva-5');
  });

  it('INC se suma cuando el producto lo causa', async () => {
    const r = await service.impuestosDeLinea(
      { clasificacionIva: ClasificacionIva.GRAVADO_19, ivaImpuestoId: null, incAplica: true, incImpuestoId: 'inc-8' },
      new Decimal(10000),
      fakeTx([IVA19, INC8]),
    );
    expect(r).toHaveLength(2);
    expect(r.map((i) => i.impuestoId).sort()).toEqual(['inc-8', 'iva-19']);
  });

  it('sin catálogo de IVA configurado → línea sin impuesto (no rompe la venta)', async () => {
    const r = await service.impuestosDeLinea(
      { clasificacionIva: ClasificacionIva.GRAVADO_19, ivaImpuestoId: null, incAplica: false, incImpuestoId: null },
      new Decimal(10000),
      fakeTx([]),
    );
    expect(r).toHaveLength(0);
  });
});
