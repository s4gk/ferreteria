import Decimal from 'decimal.js';

/**
 * Redondeo de moneda colombiana al múltiplo configurado (p. ej. $50).
 * Usar SIEMPRE Decimal para dinero/cantidades; nunca `number`.
 */
export function redondearCop(valor: Decimal | number | string, multiplo = 50): Decimal {
  const d = new Decimal(valor);
  if (multiplo <= 0) return d;
  return d.div(multiplo).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(multiplo);
}

const COP = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0,
});

/**
 * Formato de pesos colombianos para texto que LEE una persona (mensajes de
 * WhatsApp, asuntos de correo). Misma convención que el frontend: separador
 * de miles y sin decimales.
 *
 * No usar para cálculos ni para el payload de la DIAN — ahí van los valores
 * numéricos sin formatear.
 */
export function formatearCop(valor: Decimal | number | string): string {
  return COP.format(Number(valor) || 0);
}

/** Conversión de una cantidad en UDM seleccionada a UDM base. */
export function convertirABase(cantidad: Decimal | number | string, factor: Decimal | number | string): Decimal {
  return new Decimal(cantidad).times(factor);
}

/** Conversión inversa: de UDM base a una UDM seleccionada. */
export function convertirDesdeBase(cantidadBase: Decimal | number | string, factor: Decimal | number | string): Decimal {
  return new Decimal(cantidadBase).div(factor);
}

export { Decimal };
