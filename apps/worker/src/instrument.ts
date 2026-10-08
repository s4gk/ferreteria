import * as Sentry from '@sentry/node';

/**
 * Inicialización de Sentry. DEBE importarse ANTES que cualquier otro módulo
 * (primera línea útil de main.ts) para que instrumente bien las librerías.
 *
 * Es un **no-op si no hay `SENTRY_DSN`**, así que en desarrollo y en la demo no
 * envía nada ni hace falta configurar nada. Para activarlo: crear el proyecto
 * en sentry.io y pegar el DSN en `.env.secretos`.
 */

/**
 * Claves cuyo valor NUNCA sale del servidor. Dos motivos distintos:
 * credenciales (una contraseña en un informe de error es una fuga) y datos
 * personales — el sistema guarda cédulas y teléfonos de clientes, y la Ley 1581
 * no deja mandarlos a un tercero solo para depurar.
 */
const CLAVES_SENSIBLES = [
  'password', 'contrasena', 'contraseña', 'clave',
  'token', 'accesstoken', 'refreshtoken', 'authorization', 'cookie',
  'secret', 'apikey', 'api_key', 'dsn', 'passphrase',
  'documento', 'cedula', 'nit', 'telefono', 'celular', 'email', 'direccion',
];

const REDACTADO = '[redactado]';

/** Reemplaza en profundidad el valor de cualquier clave sensible. */
export function limpiar(valor: unknown, profundidad = 0): unknown {
  if (profundidad > 6 || valor === null || typeof valor !== 'object') return valor;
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
 * ⚠️ Sentry entrega `request.data` como **texto crudo**, no como objeto: pasarlo
 * por `limpiar()` a secas no hacía nada y la contraseña salía en claro
 * (verificado contra un Sentry falso local). Hay que parsearlo primero.
 *
 * Si no es JSON no se puede inspeccionar, y un cuerpo que no se puede
 * inspeccionar no se manda: en un sistema que guarda cédulas, el valor de
 * depurar no compensa el riesgo de filtrarlas.
 */
export function limpiarCuerpo(data: unknown): unknown {
  if (data === undefined || data === null) return data;
  if (typeof data === 'string') {
    try {
      return JSON.stringify(limpiar(JSON.parse(data)));
    } catch {
      return REDACTADO;
    }
  }
  return limpiar(data);
}

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENV ?? process.env.NODE_ENV ?? 'development',
    release: process.env.SENTRY_RELEASE,
    // Muestreo de trazas de performance. 0 = solo errores, que es lo que
    // interesa hoy; subirlo consume cuota rápido.
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0),
    // Sin esto Sentry adjunta IP y datos de la petición por su cuenta.
    sendDefaultPii: false,
    /**
     * Ruido que no es un bug del sistema: el cliente que cierra la pestaña a
     * mitad de una petición, o el healthcheck que llega mientras se recarga.
     */
    ignoreErrors: [
      'ECONNRESET',
      'EPIPE',
      'request aborted',
      'Client has encountered a connection error',
    ],
    beforeSend(evento) {
      if (evento.request) {
        evento.request.data = limpiarCuerpo(evento.request.data);
        delete evento.request.cookies;
        delete evento.request.headers;
      }
      evento.extra = limpiar(evento.extra) as Record<string, unknown>;
      return evento;
    },
  });

  // Con un proyecto de Sentry por aplicación esto no separa aplicaciones, sino
  // procesos: api, worker y web comparten proyecto y así se sabe cuál falló.
  Sentry.setTag('servicio', process.env.SENTRY_SERVICIO ?? 'worker');
}

export const sentryHabilitado = Boolean(dsn);
