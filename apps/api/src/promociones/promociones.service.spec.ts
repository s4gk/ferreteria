import { BadRequestException } from '@nestjs/common';
import { TipoPromocion } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PromocionesService, type ItemPromo } from './promociones.service';

/**
 * Tests del MOTOR de promociones (lógica pura de dinero, sin Prisma):
 * selección de la mejor promo, condiciones por tipo (DESCUENTO / PRONTO_PAGO /
 * VOLUMEN / NXM), targeting por producto/categoría, tope al valor de la línea,
 * y validación de parámetros al crear (RF-PROM-01..04).
 */
describe('PromocionesService (motor)', () => {
  const svc = new PromocionesService({} as never);

  /** Construye una PromoVigente mínima con sus targets. */
  function promo(p: Partial<Record<string, unknown>>): never {
    return {
      id: p.id ?? 'promo1',
      nombre: p.nombre ?? 'Promo',
      tipo: p.tipo,
      porcentaje: p.porcentaje ?? null,
      cantidadMinima: p.cantidadMinima ?? null,
      cantidadPaga: p.cantidadPaga ?? null,
      productos: p.productos ?? [],
    } as never;
  }

  function item(cantidad: number, precio: number, extra?: Partial<ItemPromo>): ItemPromo {
    return {
      productoId: extra?.productoId ?? 'p1',
      categoriaId: extra?.categoriaId ?? null,
      cantidad: new Decimal(cantidad),
      precioUnitario: new Decimal(precio),
    };
  }

  // ── DESCUENTO ─────────────────────────────────────────────────────────────
  it('DESCUENTO aplica el porcentaje sobre el bruto de la línea', () => {
    const promos = [promo({ tipo: TipoPromocion.DESCUENTO, porcentaje: 10 })];
    const r = svc.descuentoLinea(promos, item(10, 100), true); // bruto 1000
    expect(r.descuento.toNumber()).toBe(100);
    expect(r.promo?.tipo).toBe(TipoPromocion.DESCUENTO);
  });

  // ── PRONTO_PAGO ─────────────────────────────────────────────────────────────
  it('PRONTO_PAGO descuenta solo si es de contado', () => {
    const promos = [promo({ tipo: TipoPromocion.PRONTO_PAGO, porcentaje: 5 })];
    expect(svc.descuentoLinea(promos, item(4, 250), true).descuento.toNumber()).toBe(50); // 1000*5%
    expect(svc.descuentoLinea(promos, item(4, 250), false).descuento.toNumber()).toBe(0); // a crédito no aplica
  });

  // ── VOLUMEN ────────────────────────────────────────────────────────────────
  it('VOLUMEN solo aplica al alcanzar la cantidad mínima', () => {
    const promos = [promo({ tipo: TipoPromocion.VOLUMEN, porcentaje: 10, cantidadMinima: 5 })];
    expect(svc.descuentoLinea(promos, item(4, 100), true).descuento.toNumber()).toBe(0); // 4 < 5
    expect(svc.descuentoLinea(promos, item(5, 100), true).descuento.toNumber()).toBe(50); // 5 >= 5 → 500*10%
  });

  it('VOLUMEN con cantidadMinima 0 no aplica (guarda min>0)', () => {
    const promos = [promo({ tipo: TipoPromocion.VOLUMEN, porcentaje: 10, cantidadMinima: 0 })];
    expect(svc.descuentoLinea(promos, item(100, 100), true).descuento.toNumber()).toBe(0);
  });

  // ── NXM ──────────────────────────────────────────────────────────────────
  it('NXM (3x2) regala floor(cant/N)*(N-M) unidades', () => {
    const promos = [promo({ tipo: TipoPromocion.NXM, cantidadMinima: 3, cantidadPaga: 2 })];
    // cant 6, precio 1000 → grupos=2, gratis=2*(3-2)=2 unidades → 2000
    expect(svc.descuentoLinea(promos, item(6, 1000), true).descuento.toNumber()).toBe(2000);
    // cant 5 → grupos=1, gratis=1 → 1000
    expect(svc.descuentoLinea(promos, item(5, 1000), true).descuento.toNumber()).toBe(1000);
    // cant 2 (< N) → grupos=0 → 0
    expect(svc.descuentoLinea(promos, item(2, 1000), true).descuento.toNumber()).toBe(0);
  });

  it('NXM inválido (M >= N) no descuenta', () => {
    const promos = [promo({ tipo: TipoPromocion.NXM, cantidadMinima: 2, cantidadPaga: 3 })];
    expect(svc.descuentoLinea(promos, item(10, 1000), true).descuento.toNumber()).toBe(0);
  });

  // ── Targeting ───────────────────────────────────────────────────────────────
  it('sin targets aplica a TODO; con target de producto solo al producto', () => {
    const global = [promo({ tipo: TipoPromocion.DESCUENTO, porcentaje: 10 })];
    expect(svc.descuentoLinea(global, item(1, 1000, { productoId: 'x' }), true).descuento.toNumber()).toBe(100);

    const soloP2 = [promo({ tipo: TipoPromocion.DESCUENTO, porcentaje: 10, productos: [{ productoId: 'p2', categoriaId: null }] })];
    expect(svc.descuentoLinea(soloP2, item(1, 1000, { productoId: 'p1' }), true).descuento.toNumber()).toBe(0);
    expect(svc.descuentoLinea(soloP2, item(1, 1000, { productoId: 'p2' }), true).descuento.toNumber()).toBe(100);
  });

  it('target por categoría aplica cuando la categoría del ítem coincide', () => {
    const promos = [promo({ tipo: TipoPromocion.DESCUENTO, porcentaje: 20, productos: [{ productoId: null, categoriaId: 'catA' }] })];
    expect(svc.descuentoLinea(promos, item(1, 500, { categoriaId: 'catA' }), true).descuento.toNumber()).toBe(100);
    expect(svc.descuentoLinea(promos, item(1, 500, { categoriaId: 'catB' }), true).descuento.toNumber()).toBe(0);
  });

  // ── Selección de la mejor + tope ────────────────────────────────────────────
  it('elige la promo de MAYOR descuento entre varias aplicables', () => {
    const promos = [
      promo({ id: 'a', tipo: TipoPromocion.DESCUENTO, porcentaje: 5 }),
      promo({ id: 'b', tipo: TipoPromocion.DESCUENTO, porcentaje: 15 }),
    ];
    const r = svc.descuentoLinea(promos, item(10, 100), true); // bruto 1000 → 50 vs 150
    expect(r.descuento.toNumber()).toBe(150);
    expect(r.promo?.id).toBe('b');
  });

  it('el descuento nunca supera el valor bruto de la línea', () => {
    const promos = [promo({ tipo: TipoPromocion.DESCUENTO, porcentaje: 150 })];
    const r = svc.descuentoLinea(promos, item(2, 100), true); // bruto 200; 150% daría 300 → tope 200
    expect(r.descuento.toNumber()).toBe(200);
  });

  it('sin promos vigentes el descuento es 0 y no hay promo asociada', () => {
    const r = svc.descuentoLinea([], item(10, 100), true);
    expect(r.descuento.toNumber()).toBe(0);
    expect(r.promo).toBeUndefined();
  });

  // ── validarParametros (al crear) ────────────────────────────────────────────
  const validar = (dto: unknown) => (svc as unknown as { validarParametros(d: unknown): void }).validarParametros(dto);

  it('rechaza DESCUENTO/VOLUMEN/PRONTO_PAGO sin porcentaje > 0', () => {
    expect(() => validar({ tipo: TipoPromocion.DESCUENTO, porcentaje: 0 })).toThrow(BadRequestException);
    expect(() => validar({ tipo: TipoPromocion.PRONTO_PAGO })).toThrow(BadRequestException);
    expect(() => validar({ tipo: TipoPromocion.VOLUMEN, porcentaje: 10 })).toThrow(/cantidadMinima/); // falta min
  });

  it('rechaza NXM si M >= N o faltan cantidades', () => {
    expect(() => validar({ tipo: TipoPromocion.NXM, cantidadMinima: 2, cantidadPaga: 2 })).toThrow(BadRequestException);
    expect(() => validar({ tipo: TipoPromocion.NXM, cantidadMinima: 3 })).toThrow(BadRequestException);
  });

  it('acepta parámetros válidos', () => {
    expect(() => validar({ tipo: TipoPromocion.DESCUENTO, porcentaje: 10 })).not.toThrow();
    expect(() => validar({ tipo: TipoPromocion.VOLUMEN, porcentaje: 10, cantidadMinima: 5 })).not.toThrow();
    expect(() => validar({ tipo: TipoPromocion.NXM, cantidadMinima: 3, cantidadPaga: 2 })).not.toThrow();
  });
});
