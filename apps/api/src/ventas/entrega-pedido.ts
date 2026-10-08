import Decimal from 'decimal.js';

/**
 * Reparto de una venta contra el encargo que entrega.
 *
 * Vive aparte de `VentasService` porque es la única parte de la entrega que
 * decide algo —cuánto se abona a cada línea y en qué estado queda el pedido— y
 * no necesita base de datos para hacerlo: la venta ya sabe qué despachó y el
 * pedido qué debía.
 *
 * Las cantidades se cruzan en UDM BASE: el encargo pudo pedirse en bultos y
 * despacharse en unidades sueltas.
 */

export type LineaPedidoAbono = {
  id: string;
  productoId: string;
  /** Factor de la UDM de la línea respecto de la base (1 = misma unidad). */
  factor: Decimal;
  cantidad: Decimal;
  cantidadEntregada: Decimal;
};

export type Abono = { id: string; cantidadEntregada: Decimal };

export type Reparto = {
  /** Líneas que hay que actualizar (solo las que recibieron algo). */
  abonos: Abono[];
  /** Estado en que queda el pedido, o null si no cambia. */
  estado: 'PARCIAL' | 'COMPLETADO' | null;
};

/**
 * @param lineas líneas del pedido con lo ya entregado
 * @param despachado cantidades de esta venta por producto, en UDM base
 * @param estadoActual estado del pedido antes de la entrega
 */
export function repartirEntrega(
  lineas: LineaPedidoAbono[],
  despachado: Map<string, Decimal>,
  estadoActual: string,
): Reparto {
  // Copia: repartir va gastando lo despachado y no debe tocar lo que le pasaron.
  const disponible = new Map(despachado);
  const abonos: Abono[] = [];
  let pendienteTotal = new Decimal(0);
  let entregadoTotal = new Decimal(0);

  for (const l of lineas) {
    const pendiente = Decimal.max(l.cantidad.minus(l.cantidadEntregada), 0);
    const hay = disponible.get(l.productoId) ?? new Decimal(0);
    // Lo que la venta trae de este producto, convertido a la UDM de la línea.
    const cabe = l.factor.isZero() ? new Decimal(0) : hay.dividedBy(l.factor);
    const abono = Decimal.min(pendiente, cabe);

    if (abono.greaterThan(0)) {
      disponible.set(l.productoId, hay.minus(abono.times(l.factor)));
      abonos.push({ id: l.id, cantidadEntregada: l.cantidadEntregada.plus(abono) });
    }

    pendienteTotal = pendienteTotal.plus(pendiente.minus(abono));
    entregadoTotal = entregadoTotal.plus(l.cantidadEntregada.plus(abono));
  }

  const estado =
    pendienteTotal.lessThanOrEqualTo(0)
      ? 'COMPLETADO'
      : entregadoTotal.greaterThan(0)
        ? 'PARCIAL'
        : null;

  return { abonos, estado: estado === estadoActual ? null : estado };
}
