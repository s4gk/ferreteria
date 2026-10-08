/**
 * Opciones compartidas por las tres inicializaciones de Sentry en Next
 * (navegador, servidor y edge). Se centralizan aquí para que no se
 * desincronicen: si el filtro de ruido solo estuviera en el cliente, el mismo
 * error llegaría igual desde el render del servidor.
 */

/**
 * Claves cuyo valor NUNCA sale de la aplicación. Credenciales por razones
 * obvias, y datos personales porque el sistema maneja cédulas y teléfonos de
 * clientes: la Ley 1581 no permite mandarlos a un tercero solo para depurar.
 */
const CLAVES_SENSIBLES = [
  "password", "contrasena", "contraseña", "clave",
  "token", "accesstoken", "refreshtoken", "authorization", "cookie",
  "secret", "apikey", "api_key", "dsn", "passphrase",
  "documento", "cedula", "nit", "telefono", "celular", "email", "direccion",
];

const REDACTADO = "[redactado]";

export function limpiar(valor: unknown, profundidad = 0): unknown {
  if (profundidad > 6 || valor === null || typeof valor !== "object") return valor;
  if (Array.isArray(valor)) return valor.map((v) => limpiar(v, profundidad + 1));
  const salida: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(valor as Record<string, unknown>)) {
    salida[k] = CLAVES_SENSIBLES.includes(k.toLowerCase()) ? REDACTADO : limpiar(v, profundidad + 1);
  }
  return salida;
}

/**
 * Limpia el cuerpo de la petición.
 *
 * ⚠️ Sentry entrega `request.data` como **texto crudo**, no como objeto:
 * pasarlo por `limpiar()` a secas no hacía nada y la contraseña salía en claro
 * (verificado contra un Sentry falso local). Hay que parsearlo primero.
 *
 * Si no es JSON no se puede inspeccionar, y un cuerpo que no se puede
 * inspeccionar no se manda.
 */
export function limpiarCuerpo(data: unknown): unknown {
  if (data === undefined || data === null) return data;
  if (typeof data === "string") {
    try {
      return JSON.stringify(limpiar(JSON.parse(data)));
    } catch {
      return REDACTADO;
    }
  }
  return limpiar(data);
}

/**
 * Ruido que no es un fallo del sistema. Sin esto, el 90 % de lo que llega de un
 * navegador son extensiones del usuario y cortes de red, y el ruido esconde los
 * errores de verdad además de gastar la cuota.
 */
export const RUIDO = [
  // Avisos del navegador, no fallos.
  "ResizeObserver loop limit exceeded",
  "ResizeObserver loop completed with undelivered notifications",
  // Conexión perdida o pestaña cerrada a mitad de una petición.
  "Failed to fetch",
  "NetworkError when attempting to fetch resource",
  "Load failed",
  "The operation was aborted",
  "AbortError",
  // Navegación durante una carga (Next cancela y reintenta solo).
  "Abort fetching component for route",
  // Extensiones del navegador inyectando código.
  "Non-Error promise rejection captured",
];

/** Orígenes cuyo código no es nuestro: extensiones del navegador. */
export const URLS_IGNORADAS = [
  /extensions\//i,
  /^chrome-extension:\/\//i,
  /^moz-extension:\/\//i,
  /^safari-web-extension:\/\//i,
];

/** Opciones comunes a los tres entornos. */
export function opcionesComunes() {
  return {
    environment: process.env.NEXT_PUBLIC_SENTRY_ENV ?? process.env.NODE_ENV ?? "development",
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
    // 0 = solo errores. Las trazas de performance gastan cuota muy rápido.
    tracesSampleRate: Number(process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? 0),
    // Sin esto Sentry adjunta la IP y datos de la petición por su cuenta.
    sendDefaultPii: false,
    ignoreErrors: RUIDO,
    denyUrls: URLS_IGNORADAS,
  };
}
