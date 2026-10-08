#!/usr/bin/env bash
#
# INSTALADOR DE PRODUCCIÓN — deja una instancia nueva lista para operar.
#
# El despliegue es UNA INSTANCIA POR CLIENTE (no multi-tenant): este script
# crea la base, le aplica el esquema, siembra lo fundacional (RBAC, UDMs,
# impuestos, empresa, administrador) y escribe la configuración de pm2 con
# secretos recién generados.
#
# NO crea datos del cliente (bodegas, cajas, productos, resolución DIAN): eso
# lo carga el operador desde la aplicación.
#
# Uso:
#   EMPRESA_RAZON_SOCIAL="Ferretería X SAS" EMPRESA_NIT=900123456 EMPRESA_DV=7 \
#   ADMIN_EMAIL=admin@cliente.com \
#   scripts/instalar-produccion.sh
#
# Variables opcionales:
#   INSTANCIA         nombre corto de la instancia (default: produccion)
#   PGHOST/PGPORT     servidor de Postgres (default 127.0.0.1 / 5433)
#   PGUSER/PGPASSWORD credenciales (default ferreteria/ferreteria)
#   DB_NOMBRE         base a crear (default ferreteria_<INSTANCIA>)
#   API_PORT/WEB_PORT puertos (default 4210 / 4201)
#   ADMIN_PASSWORD    si no se da, se genera una fuerte y se muestra UNA vez
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

INSTANCIA="${INSTANCIA:-produccion}"
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5433}"
PGUSER="${PGUSER:-ferreteria}"
PGPASSWORD="${PGPASSWORD:-ferreteria}"
DB_NOMBRE="${DB_NOMBRE:-ferreteria_${INSTANCIA}}"
API_PORT="${API_PORT:-4210}"
WEB_PORT="${WEB_PORT:-4201}"
export PGPASSWORD

BASE_URL="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}"
DB_URL="${BASE_URL}/${DB_NOMBRE}?schema=public&connection_limit=25&pool_timeout=20"
ENV_FILE="$ROOT/.env.${INSTANCIA}"
ECO_FILE="$ROOT/ecosystem.${INSTANCIA}.config.js"

paso() { echo -e "\n\033[1;34m▸ $*\033[0m"; }
ok()   { echo "  ✔ $*"; }
err()  { echo -e "  \033[1;31m✘ $*\033[0m" >&2; }

# ── 0) Requisitos ─────────────────────────────────────────────────────────────
paso "Verificando requisitos"
for cmd in psql node npx openssl; do
  command -v "$cmd" >/dev/null 2>&1 || { err "falta '$cmd' en el PATH"; exit 1; }
done
ok "psql, node, npx y openssl disponibles"

if ! psql "${BASE_URL}/postgres" -tAc 'SELECT 1' >/dev/null 2>&1; then
  err "no se pudo conectar a Postgres en ${PGHOST}:${PGPORT} con el usuario ${PGUSER}"
  exit 1
fi
ok "Postgres responde en ${PGHOST}:${PGPORT}"

: "${EMPRESA_RAZON_SOCIAL:?Define EMPRESA_RAZON_SOCIAL}"
: "${EMPRESA_NIT:?Define EMPRESA_NIT}"
: "${ADMIN_EMAIL:?Define ADMIN_EMAIL}"
ok "datos de la empresa presentes"

# ── 1) Base de datos ──────────────────────────────────────────────────────────
paso "Preparando la base '${DB_NOMBRE}'"
EXISTE="$(psql "${BASE_URL}/postgres" -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NOMBRE}'")"
if [ "$EXISTE" = "1" ]; then
  # Nunca instalar encima de datos ajenos sin que alguien lo diga explícitamente.
  TABLAS="$(psql "$DB_URL" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null || echo 0)"
  if [ "${TABLAS:-0}" -gt 0 ] && [ "${REINSTALAR:-no}" != "si" ]; then
    err "la base '${DB_NOMBRE}' ya existe y tiene ${TABLAS} tablas."
    echo "     Si es una instalación nueva, usa otro DB_NOMBRE."
    echo "     Si de verdad quieres continuar sobre ella, repite con REINSTALAR=si"
    echo "     (las migraciones son aditivas; NO se borra nada)."
    exit 1
  fi
  ok "la base ya existía (se continúa sobre ella)"
else
  psql "${BASE_URL}/postgres" -qc "CREATE DATABASE \"${DB_NOMBRE}\" OWNER \"${PGUSER}\";"
  ok "base creada"
fi

# ── 2) Esquema ────────────────────────────────────────────────────────────────
paso "Aplicando el esquema (migraciones)"
cd "$ROOT/packages/db"
DATABASE_URL="$DB_URL" npx prisma migrate deploy 2>&1 | sed 's/^/    /'
ok "migraciones aplicadas"

# Verificación real: el esquema resultante debe coincidir con schema.prisma.
DIFF="$(DATABASE_URL="$DB_URL" npx prisma migrate diff \
  --from-schema-datasource ./prisma/schema.prisma \
  --to-schema-datamodel ./prisma/schema.prisma --script 2>/dev/null || true)"
if echo "$DIFF" | grep -q "empty migration"; then
  ok "el esquema coincide exactamente con schema.prisma"
else
  err "el esquema quedó desalineado con schema.prisma:"
  echo "$DIFF" | head -20
  exit 1
fi

# ── 3) Datos fundacionales ────────────────────────────────────────────────────
paso "Sembrando datos fundacionales"
DATABASE_URL="$DB_URL" npx tsx prisma/seed-produccion.ts 2>&1 | sed 's/^/    /'

# ── 4) Secretos y configuración ───────────────────────────────────────────────
paso "Generando secretos y configuración de pm2"
if [ -f "$ENV_FILE" ]; then
  ok "$(basename "$ENV_FILE") ya existía — se conservan sus secretos"
  # shellcheck disable=SC1090
  JWT_SECRET="$(grep -E '^JWT_SECRET=' "$ENV_FILE" | cut -d= -f2- | tr -d '"')"
  JWT_REFRESH_SECRET="$(grep -E '^JWT_REFRESH_SECRET=' "$ENV_FILE" | cut -d= -f2- | tr -d '"')"
else
  JWT_SECRET="$(openssl rand -hex 48)"
  JWT_REFRESH_SECRET="$(openssl rand -hex 48)"
  cat > "$ENV_FILE" <<EOF
# Secretos de la instancia '${INSTANCIA}'. Generados por instalar-produccion.sh.
# NO versionar. JWT_SECRET debe coincidir con AUTH_SECRET del frontend.
DATABASE_URL="${DB_URL}"
JWT_SECRET="${JWT_SECRET}"
JWT_REFRESH_SECRET="${JWT_REFRESH_SECRET}"

# ── Servicios externos (opcionales) ──────────────────────────────────────────
# Rellenar cuando el cliente tenga las cuentas. Vacío = integración inerte:
# el envío se simula (queda en el log) y Sentry no se inicializa. Tras editar:
#   pm2 start ecosystem.${INSTANCIA}.config.js --update-env
# Detalle de cada variable en .env.secretos.example.
WHATSAPP_ADAPTER="kapso"
KAPSO_API_KEY=""
KAPSO_PHONE_NUMBER_ID=""
EMAIL_ADAPTER="mock"
RESEND_API_KEY=""
EMAIL_FROM=""
SENTRY_DSN=""
EOF
  chmod 600 "$ENV_FILE"
  ok "secretos nuevos en $(basename "$ENV_FILE") (permisos 600)"
fi

cat > "$ECO_FILE" <<EOF
/**
 * pm2 — instancia de PRODUCCIÓN '${INSTANCIA}'.
 * Generado por scripts/instalar-produccion.sh. Los secretos viven en
 * .env.${INSTANCIA} (fuera del control de versiones).
 *
 * El nombre TIENE que terminar en .config.js: pm2 solo interpreta como
 * ecosystem los archivos con ese sufijo; con otro nombre lo ejecuta como
 * un script suelto y arranca una sola app inservible.
 *
 * Levantar:  pm2 start ecosystem.${INSTANCIA}.config.js && pm2 save
 */
const path = require('path');
const { leerEnv, sinVacios } = require('./deploy/leer-env');
const ROOT = __dirname;

// Lee los secretos de la instancia (no van en este archivo).
const secretos = leerEnv(path.join(ROOT, '.env.${INSTANCIA}'), { obligatorio: true });

// Servicios externos. Una clave vacía NO se inyecta: el adaptador la ve como
// ausente y cae a modo simulado. Filtrar los vacíos es necesario porque los
// adaptadores resuelven sus valores por omisión con ??, que no trata la cadena
// vacía como ausente (un KAPSO_BASE_URL="" dejaría la URL en blanco).
const integraciones = sinVacios({
  WHATSAPP_ADAPTER: secretos.WHATSAPP_ADAPTER || 'kapso',
  KAPSO_API_KEY: secretos.KAPSO_API_KEY,
  KAPSO_PHONE_NUMBER_ID: secretos.KAPSO_PHONE_NUMBER_ID,
  WHATSAPP_TOKEN: secretos.WHATSAPP_TOKEN,
  WHATSAPP_PHONE_ID: secretos.WHATSAPP_PHONE_ID,
  EMAIL_ADAPTER: secretos.EMAIL_ADAPTER || 'mock',
  RESEND_API_KEY: secretos.RESEND_API_KEY,
  EMAIL_FROM: secretos.EMAIL_FROM,
  SENTRY_DSN: secretos.SENTRY_DSN,
  SENTRY_ENV: secretos.SENTRY_ENV,
});

const sharedEnv = {
  ...integraciones,
  NODE_ENV: 'production',
  DATABASE_URL: secretos.DATABASE_URL,
  REDIS_URL: 'redis://127.0.0.1:6379',
  JWT_SECRET: secretos.JWT_SECRET,
  JWT_REFRESH_SECRET: secretos.JWT_REFRESH_SECRET,
  JWT_ACCESS_TTL: '3600',
  JWT_REFRESH_TTL: '2592000',
  // Producción: la DIAN aún va por el adaptador simulado hasta que exista el
  // adaptador real del proveedor tecnológico. NO facturar de verdad con esto.
  FE_ADAPTER: 'mock',
  FE_DIAN_AMBIENTE: 'habilitacion',
  // Endurecimiento propio de producción:
  EXIGIR_2FA_ADMIN: 'on',   // el administrador debe usar segundo factor
  SWAGGER: 'off',           // sin documentación pública de la API
  DIAN_REINTENTO: 'on',     // reintento automático de contingencias
};

module.exports = {
  apps: [
    {
      name: 'ferreteria-${INSTANCIA}-api',
      cwd: path.join(ROOT, 'apps/api'),
      script: 'dist/main.js',
      env: { ...sharedEnv, API_PORT: '${API_PORT}' },
      exp_backoff_restart_delay: 500,
      max_restarts: 50,
    },
    {
      name: 'ferreteria-${INSTANCIA}-worker',
      cwd: path.join(ROOT, 'apps/worker'),
      script: 'dist/main.js',
      env: { ...sharedEnv },
      exp_backoff_restart_delay: 500,
      max_restarts: 50,
    },
    {
      name: 'ferreteria-${INSTANCIA}-web',
      cwd: path.join(ROOT, 'frontend'),
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p ${WEB_PORT} -H 127.0.0.1',
      env: {
        NODE_ENV: 'production',
        API_PROXY_TARGET: 'http://127.0.0.1:${API_PORT}',
        AUTH_SECRET: secretos.JWT_SECRET,
      },
      exp_backoff_restart_delay: 500,
      max_restarts: 50,
    },
  ],
};
EOF
ok "$(basename "$ECO_FILE") escrito"

# ── 5) Resumen ────────────────────────────────────────────────────────────────
paso "Instalación terminada"
cat <<EOF
  Instancia : ${INSTANCIA}
  Base      : ${DB_NOMBRE} en ${PGHOST}:${PGPORT}
  API       : puerto ${API_PORT}    ·  Web: puerto ${WEB_PORT}
  Secretos  : ${ENV_FILE}  (permisos 600, NO versionar)

  Siguiente:
    1) Compilar:  (cd apps/api && rm -f tsconfig.tsbuildinfo && rm -rf dist && npm run build)
                  (cd frontend && npm run build)
    2) Arrancar:  pm2 start ecosystem.${INSTANCIA}.config.js && pm2 save
    3) Entrar con ${ADMIN_EMAIL} y la contraseña de arriba (te la hará cambiar),
       y activar el segundo factor cuando lo pida.
    4) Cargar los datos del cliente: sedes/bodegas, cajas, productos y la
       resolución de numeración DIAN real.

  Pendiente fuera de este script: adaptador DIAN real, dominio + HTTPS,
  y el destino del backup off-site cifrado.
EOF
