import * as Sentry from "@sentry/nextjs";
import { opcionesComunes } from "@/lib/sentry-comun";

/**
 * Sentry en el runtime edge (aquí: el middleware que verifica el JWT).
 * El edge no tiene APIs de Node, así que la configuración va al mínimo.
 */
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  ...opcionesComunes(),
  environment: process.env.SENTRY_ENV ?? opcionesComunes().environment,
});

Sentry.setTag("servicio", process.env.SENTRY_SERVICIO ?? "web-edge");
