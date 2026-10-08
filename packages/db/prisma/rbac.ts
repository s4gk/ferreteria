/**
 * El catálogo RBAC vive en `src/rbac.ts` para que también lo pueda importar la
 * API (`@ferreteria/db`), que necesita saber qué permisos lleva el rol CLIENTE
 * al atender WhatsApp. Aquí queda solo el reenvío para no tocar los dos seeds,
 * que lo importan como `./rbac` desde el principio.
 */
export * from '../src/rbac';
