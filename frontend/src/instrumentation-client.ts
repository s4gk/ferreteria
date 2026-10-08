import * as Sentry from "@sentry/nextjs";
import { limpiar, limpiarCuerpo, opcionesComunes } from "@/lib/sentry-comun";

/**
 * Sentry en el NAVEGADOR. Es el que captura lo que hoy nadie ve: el error de
 * JavaScript que deja al cajero con la pantalla en blanco y del que solo nos
 * enteramos si llama.
 *
 * ⚠️ El DSN del navegador se incrusta en el bundle **en tiempo de compilación**,
 * no al arrancar. Por eso es `NEXT_PUBLIC_*` y por eso tiene que estar presente
 * cuando se corre `npm run build`: ponerlo solo en el entorno de pm2 no sirve.
 *
 * Sin DSN no se inicializa nada: en desarrollo no envía ni un evento.
 */
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    ...opcionesComunes(),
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
}

// Permite a Sentry medir las navegaciones del App Router. Es inofensivo si no
// se inicializó.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
