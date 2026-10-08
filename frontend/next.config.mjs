import { withSentryConfig } from "@sentry/nextjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Proxy mismo-origen hacia la API NestJS de ferretería: el navegador llama a
  // /api/* (relativo) y Next lo reenvía al backend local. Evita exponer el
  // puerto del API y elimina CORS; funciona igual detrás de túnel o proxy 80/443.
  async rewrites() {
    const apiOrigin = process.env.API_PROXY_TARGET ?? "http://127.0.0.1:4110";
    return [{ source: "/api/:path*", destination: `${apiOrigin}/api/:path*` }];
  },
};

/**
 * Envoltura de Sentry. Sin `SENTRY_AUTH_TOKEN` NO sube source maps y el build
 * sigue igual de rápido; con él, los stack traces del navegador dejan de ser
 * código minificado ilegible.
 *
 * `silent` evita que el build llene la salida de avisos cuando no hay token,
 * que es el caso normal en desarrollo.
 */
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: !process.env.SENTRY_AUTH_TOKEN,
  // Los source maps se suben a Sentry y se BORRAN del servidor: si quedaran
  // servidos públicamente, cualquiera podría reconstruir el código fuente.
  sourcemaps: { deleteSourcemapsAfterUpload: true },
  // Sirve los eventos por una ruta propia para que los bloqueadores de anuncios
  // no se coman los informes de error (bloquean el dominio de Sentry).
  tunnelRoute: "/monitoring",
  // Nota: aquí iba `disableLogger`, que quedó obsoleto. Su reemplazo
  // (`webpack.treeshake.removeDebugLogging`) NO funciona con Turbopack, que es
  // lo que usa Next 16 por defecto, así que se deja el comportamiento estándar
  // en vez de poner una opción que no hace nada y ensucia el build con avisos.
});
