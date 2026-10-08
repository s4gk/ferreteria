# Ferretería ERP/CRM

Sistema ERP/CRM **single-tenant** de gestión interna para una ferretería colombiana, con multi-bodega y facturación electrónica **DIAN**.

> Sin ecommerce ni portal B2B. Una sola entidad jurídica (un NIT). La separación es por **bodega/sucursal**, no por tenant.

## Stack

- **Monorepo:** pnpm workspaces + Turborepo (TypeScript)
- **Backend:** NestJS + Prisma + PostgreSQL
- **Frontend:** Next.js (App Router) + shadcn/ui + Tailwind
- **Jobs:** Redis + BullMQ
- **DIAN:** patrón puerto/adaptador (Proveedor Tecnológico autorizado; adaptador `mock` por defecto)

## Estructura

```
apps/
  api/      NestJS — API principal
  worker/   Procesos BullMQ (costo, alertas, DIAN, WhatsApp/PDF)
  web/      Next.js — POS, back-office, PWA logística
packages/
  db/       Prisma schema, migraciones, seed
  shared/   DTOs/zod, contratos compartidos (incl. FacturacionElectronicaPort)
  ui/       Componentes shadcn/ui + tema premium
  config/   tsconfig / eslint / tailwind compartidos
```

## Puesta en marcha (desarrollo)

```bash
# 1. Infra local (Postgres + Redis)
docker compose up -d

# 2. Variables de entorno
cp .env.example .env

# 3. Dependencias
pnpm install

# 4. Base de datos
pnpm db:generate
pnpm db:migrate
pnpm db:seed

# 5. Levantar todo en modo dev
pnpm dev
```

- API: http://localhost:3001 · Swagger: http://localhost:3001/docs
- Web: http://localhost:3000
- Colas (Bull Board): http://localhost:3002/admin/queues

## Principios de diseño no negociables

- **Kardex append-only:** el stock es derivado de `movimiento_inventario`; no hay UPDATE/DELETE de movimientos.
- **Decimales:** cantidades `NUMERIC(18,4)`, dinero `NUMERIC(18,2)`. Nunca `number` para stock/dinero.
- **Tercero unificado** (cliente y/o proveedor).
- **Concurrencia:** bloqueo optimista (`version`) en operaciones que descuentan stock.
- **RBAC** validado en backend (el frontend solo oculta UI).

## Roadmap

Ver `requerimientos_erp_ferreteria_v2 (1).md` y el plan en `/home/dev/.claude/plans/`. 6 fases: Núcleo operativo → Finanzas/cartera → Seguridad/control → Logística → Servicios/empleados → Notificaciones/extras.
