# Instalación de un cliente nuevo (producción)

Este proyecto tiene **dos** semillas, deliberadamente separadas:

| Seed | Comando | Qué crea | Para |
|------|---------|----------|------|
| **Demo** | `pnpm --filter @ferreteria/db seed` | Empresa "Demo", bodegas Yopal/Villanueva/Monterrey, productos y resolución DIAN de ejemplo, admin `admin1234` | Desarrollo / pruebas |
| **Producción** | `pnpm --filter @ferreteria/db seed:prod` | Solo lo fundacional + empresa real + admin con **clave fuerte** | Instalar un cliente real |

> ⚠️ **Nunca** corras el seed **demo** en la base de un cliente: mete datos de prueba y una clave débil.

## Instalar desde cero

1. **Base de datos limpia** (vacía) y `DATABASE_URL` apuntando a ella.
2. **Aplicar el esquema**:
   ```bash
   pnpm --filter @ferreteria/db migrate      # prisma migrate deploy
   ```
3. **Sembrar la instalación** (parametrizada por entorno):
   ```bash
   EMPRESA_RAZON_SOCIAL="Ferretería El Ejemplo SAS" \
   EMPRESA_NIT=901234567 EMPRESA_DV=8 \
   EMPRESA_DIRECCION="Cra 10 # 20-30" EMPRESA_TELEFONO="3001234567" \
   EMPRESA_EMAIL="facturacion@cliente.com" \
   ADMIN_EMAIL="admin@cliente.com" \
   DATABASE_URL="postgres://…" \
   pnpm --filter @ferreteria/db seed:prod
   ```
   - Si no pasas `ADMIN_PASSWORD`, el seed **genera una clave fuerte** y la imprime **una sola vez** → guárdala y cámbiala al entrar.
   - Es **idempotente**: re-ejecutarlo no pisa la clave del admin ni duplica catálogos.

Lo que el seed de producción **NO** crea (lo configura el operador desde la app, son datos del cliente):

- **Sedes/bodegas**, **cajas** y sus bases de efectivo.
- **Productos**, precios y stock inicial.
- **Resolución de numeración DIAN** real (prefijo, rango, número de resolución).
- Usuarios adicionales (cajeros, bodegueros) y su caja asignada.

## Purgar datos demo de una base ya usada

Si una base arrancó con el seed demo y quieres dejarla limpia, lo más seguro es
**recrear la base** y correr `migrate` + `seed:prod`. Purgar selectivamente es
frágil (hay kardex append-only y documentos fiscales encadenados); parte siempre
de un **backup** (`scripts/backup-db.sh`) antes de tocar nada.

## Pendientes de endurecimiento (follow-up)

- **Forzar cambio de contraseña en el primer login**: requiere una columna nueva
  (`usuario.debe_cambiar_password`) + migración; hoy solo se entrega una clave
  fuerte que el admin debe cambiar manualmente.
- Poner `FE_ADAPTER` real (Alegra) antes de facturar: con `mock` la DIAN es simulada.
