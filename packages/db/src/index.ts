import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

/**
 * Cliente Prisma singleton.
 * En desarrollo se reutiliza la instancia para evitar agotar conexiones con HMR.
 */
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['warn', 'error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

// Catálogo RBAC (permisos, roles y áreas). Se exporta desde el paquete para que
// la API resuelva los permisos de un rol sin redeclararlos por su cuenta.
export * from './rbac';
