import * as Sentry from "@sentry/nextjs";

/**
 * Sentry del lado SERVIDOR de Next (render, rutas de API, middleware edge).
 *
 * Aquí el DSN sí se lee en tiempo de ejecución, así que basta con tenerlo en el
 * entorno del proceso (pm2). El del navegador es otra cosa: ver
 * `instrumentation-client.ts`.
 */
export async function register() {
  if (!process.env.SENTRY_DSN) return; // no-op en desarrollo y en la demo

  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

/** Reporta los errores que Next captura al renderizar en el servidor. */
export const onRequestError = Sentry.captureRequestError;
