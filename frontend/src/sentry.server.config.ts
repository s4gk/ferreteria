import * as Sentry from "@sentry/nextjs";
import { limpiar, limpiarCuerpo, opcionesComunes } from "@/lib/sentry-comun";

/** Sentry en el proceso Node de Next. Lo carga `instrumentation.ts`. */
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  ...opcionesComunes(),
  environment: process.env.SENTRY_ENV ?? opcionesComunes().environment,
  release: process.env.SENTRY_RELEASE ?? opcionesComunes().release,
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

Sentry.setTag("servicio", process.env.SENTRY_SERVICIO ?? "web");
