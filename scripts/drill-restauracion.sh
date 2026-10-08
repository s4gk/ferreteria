#!/usr/bin/env bash
#
# SIMULACRO DE RESTAURACIÓN — comprueba que el último backup sirve de verdad.
#
# Un backup que nunca se restauró no es un backup: es un archivo. Esto lo toma,
# lo restaura en una base temporal, comprueba que trae datos coherentes y la
# borra. NUNCA toca la base de producción.
#
# Uso:   scripts/drill-restauracion.sh
# Cron:  lo dispara pm2 (app 'ferreteria-drill-restauracion', mensual).
#
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-$HOME/.local/ferreteria-backups}"
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5433}"
PGUSER="${PGUSER:-ferreteria}"
PGPASSWORD="${PGPASSWORD:-ferreteria}"
export PGPASSWORD
BASE="postgresql://${PGUSER}:${PGPASSWORD}@${PGHOST}:${PGPORT}"
TEMP_DB="ferreteria_drill_$(date +%Y%m%d_%H%M%S)"
LOG="$BACKUP_DIR/drill.log"
ESTADO="$BACKUP_DIR/estado-drill.json"

problemas=()
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') | [drill] $*" | tee -a "$LOG"; }
mal() { problemas+=("$*"); log "✘ $*"; }

# Pase lo que pase, la base temporal no se queda viva.
limpiar() {
  psql "$BASE/postgres" -qc "DROP DATABASE IF EXISTS \"$TEMP_DB\";" >/dev/null 2>&1 || true
}
trap limpiar EXIT

escribir_estado() {
  local lista="" p
  for p in ${problemas+"${problemas[@]}"}; do
    lista="$lista${lista:+,}\"$(echo "$p" | sed 's/\\/\\\\/g; s/"/\\"/g')\""
  done
  cat > "$ESTADO" <<JSON
{"ok":$([ ${#problemas[@]} -eq 0 ] && echo true || echo false),
 "verificadoEn":"$(date -Is)",
 "archivo":"$(basename "${DUMP:-}")",
 "tablasRestauradas":${TABLAS:-null},
 "problemas":[$lista]}
JSON
}

DUMP="$(find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump' -type f | sort | tail -n1)"
if [ -z "$DUMP" ]; then
  mal "no hay ningún backup que restaurar en $BACKUP_DIR"
  escribir_estado
  exit 1
fi

log "Simulacro con $(basename "$DUMP") → base temporal $TEMP_DB"
psql "$BASE/postgres" -qc "CREATE DATABASE \"$TEMP_DB\" OWNER \"$PGUSER\";"

if ! pg_restore -d "$BASE/$TEMP_DB" --no-owner --no-privileges "$DUMP" 2>>"$LOG"; then
  mal "pg_restore falló al restaurar $(basename "$DUMP")"
  escribir_estado
  exit 1
fi

TABLAS="$(psql "$BASE/$TEMP_DB" -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")"
log "restaurada con $TABLAS tablas"
[ "${TABLAS:-0}" -ge 50 ] || mal "solo $TABLAS tablas: el dump parece incompleto"

# Que existan las tablas es poco: lo que importa es que los datos sigan cuadrando.
faltantes="$(psql "$BASE/$TEMP_DB" -tAc "
  SELECT count(*) FROM (
    SELECT s.producto_id FROM saldo_inventario s
    LEFT JOIN (SELECT producto_id, bodega_id, SUM(cantidad) suma
               FROM movimiento_inventario GROUP BY 1,2) m
      ON m.producto_id = s.producto_id AND m.bodega_id = s.bodega_id
    WHERE s.cantidad <> COALESCE(m.suma, 0)
  ) t")"
[ "${faltantes:-1}" = "0" ] || mal "el inventario restaurado tiene $faltantes descuadre(s) kardex/saldo"

for t in factura producto usuario movimiento_inventario auditoria; do
  n="$(psql "$BASE/$TEMP_DB" -tAc "SELECT count(*) FROM $t" 2>/dev/null || echo ERR)"
  [ "$n" = "ERR" ] && { mal "la tabla $t no se pudo leer"; continue; }
  log "  $t: $n fila(s)"
done

usuarios="$(psql "$BASE/$TEMP_DB" -tAc "SELECT count(*) FROM usuario WHERE activo")"
[ "${usuarios:-0}" -ge 1 ] || mal "la copia no tiene ningún usuario activo: nadie podría entrar"

escribir_estado
if [ ${#problemas[@]} -eq 0 ]; then
  log "OK: el backup se restauró y los datos cuadran."
  exit 0
fi
log "FALLÓ: ${#problemas[@]} problema(s)."
exit 1
