#!/usr/bin/env bash
#
# Restauración de un backup de ferretería.
#
# ⚠️  DESTRUCTIVO: reemplaza el contenido de la base de datos destino.
#     Por seguridad exige la variable CONFIRM=si.
#
# Uso:
#   scripts/restore-db.sh <archivo.dump>
#   CONFIRM=si scripts/restore-db.sh ~/.local/ferreteria-backups/ferreteria_20260706_030000.dump
#
set -euo pipefail

DUMP="${1:-}"
if [ -z "$DUMP" ] || [ ! -f "$DUMP" ]; then
  echo "Uso: $0 <archivo.dump>"
  echo "Backups disponibles:"
  ls -1t "${BACKUP_DIR:-$HOME/.local/ferreteria-backups}"/ferreteria_*.dump 2>/dev/null | head || echo "  (ninguno)"
  exit 1
fi

PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5433}"
PGUSER="${PGUSER:-ferreteria}"
PGDATABASE="${PGDATABASE:-ferreteria}"
export PGPASSWORD="${PGPASSWORD:-ferreteria}"

echo "Se restaurará ${DUMP}"
echo "  → ${PGDATABASE}@${PGHOST}:${PGPORT} (se sobrescriben los objetos existentes)"
if [ "${CONFIRM:-}" != "si" ]; then
  echo "Abortado. Vuelve a ejecutar con CONFIRM=si para confirmar."
  exit 1
fi

# --clean --if-exists: elimina objetos antes de recrearlos (restauración limpia).
# Detener la API antes es recomendable para evitar conexiones activas.
pg_restore --clean --if-exists --no-owner -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" "$DUMP"
echo "Restauración completada."
