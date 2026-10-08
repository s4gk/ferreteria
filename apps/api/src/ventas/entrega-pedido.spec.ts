import Decimal from 'decimal.js';
import { repartirEntrega, type LineaPedidoAbono } from './entrega-pedido';

/**
 * Entregar un encargo por partes. Antes el POS marcaba el pedido COMPLETADO de
 * golpe: entregar la mitad lo daba por cerrado y el resto desaparecía de la
 * pantalla, así que el cliente se quedaba esperando algo que ya nadie veía.
 */
describe('repartirEntrega · entrega parcial de un encargo', () => {
  const linea = (over: Partial<LineaPedidoAbono> = {}): LineaPedidoAbono => ({
    id: 'l1',
    productoId: 'p1',
    factor: new Decimal(1),
    cantidad: new Decimal(10),
    cantidadEntregada: new Decimal(0),
    ...over,
  });

  const despacho = (pares: Record<string, number>) =>
    new Map(Object.entries(pares).map(([k, v]) => [k, new Decimal(v)]));

  it('cierra el pedido cuando la venta despacha todo lo pendiente', () => {
    const r = repartirEntrega([linea()], despacho({ p1: 10 }), 'ABIERTO');
    expect(r.estado).toBe('COMPLETADO');
    expect(r.abonos).toEqual([{ id: 'l1', cantidadEntregada: new Decimal(10) }]);
  });

  it('deja el pedido PARCIAL cuando solo se entrega una parte', () => {
    const r = repartirEntrega([linea()], despacho({ p1: 4 }), 'ABIERTO');
    expect(r.estado).toBe('PARCIAL');
    expect(r.abonos[0]!.cantidadEntregada.toString()).toBe('4');
  });

  it('una segunda entrega completa el encargo sin volver a contar la primera', () => {
    const r = repartirEntrega(
      [linea({ cantidadEntregada: new Decimal(4) })],
      despacho({ p1: 6 }),
      'PARCIAL',
    );
    expect(r.estado).toBe('COMPLETADO');
    expect(r.abonos[0]!.cantidadEntregada.toString()).toBe('10');
  });

  it('cruza en UDM base: se pidieron 2 bultos y se despacharon 50 unidades', () => {
    const r = repartirEntrega(
      [linea({ factor: new Decimal(50), cantidad: new Decimal(2) })],
      despacho({ p1: 50 }),
      'ABIERTO',
    );
    expect(r.estado).toBe('PARCIAL');
    expect(r.abonos[0]!.cantidadEntregada.toString()).toBe('1');
  });

  it('no abona a un producto que la venta no despachó', () => {
    const r = repartirEntrega(
      [linea({ id: 'l1' }), linea({ id: 'l2', productoId: 'p2' })],
      despacho({ p1: 10 }),
      'ABIERTO',
    );
    expect(r.abonos.map((a) => a.id)).toEqual(['l1']);
    expect(r.estado).toBe('PARCIAL');
  });

  it('lo despachado de un producto no se reparte dos veces entre líneas iguales', () => {
    // Dos líneas del mismo producto y stock despachado para una sola: la
    // segunda queda pendiente en vez de darse por entregada.
    const r = repartirEntrega(
      [linea({ id: 'l1' }), linea({ id: 'l2' })],
      despacho({ p1: 10 }),
      'ABIERTO',
    );
    expect(r.abonos).toHaveLength(1);
    expect(r.estado).toBe('PARCIAL');
  });

  it('vender de más no infla lo entregado por encima de lo encargado', () => {
    const r = repartirEntrega([linea()], despacho({ p1: 25 }), 'ABIERTO');
    expect(r.abonos[0]!.cantidadEntregada.toString()).toBe('10');
    expect(r.estado).toBe('COMPLETADO');
  });

  it('no cambia el estado si el pedido ya estaba como quedaría', () => {
    const r = repartirEntrega([linea({ cantidadEntregada: new Decimal(4) })], despacho({}), 'PARCIAL');
    expect(r.estado).toBeNull();
    expect(r.abonos).toEqual([]);
  });
});
