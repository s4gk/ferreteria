#!/usr/bin/env bash
#
# Chequeo del estado de los backups. Responde una sola pregunta: ¿tengo una
# copia reciente y sana de la base?
#
# Sale con código 0 (bien) o 1 (problema) e imprime un resumen. Pensado para:
#   - mirarlo a mano:            scripts/backup-check.sh
#   - cron diario que avise:     scripts/backup-check.sh || (mandar alerta)
#
# Un backup que falla en silencio es peor que no tener backup: da confianza
# falsa. Por eso esto es un script aparte del que hace la copia.
#
set -uo pipefail

BACKUP_DIR="${BACKUP_DIR:-$HOME/.local/ferreteria-backups}"
MIRROR_DIR="${MIRROR_DIR:-$HOME/.local/ferreteria-backups-espejo}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-26}"
MIN_SIZE_KB="${MIN_SIZE_KB:-50}"

problemas=0
problemas_txt=()
aviso() { echo "✘ $*"; problemas=$((problemas + 1)); problemas_txt+=("$*"); }
ok() { echo "✔ $*"; }

# Deja el resultado en JSON para que el panel de salud del ERP lo muestre.
# Un chequeo que solo escribe a un log que nadie lee no avisa de nada.
ESTADO_JSON="$BACKUP_DIR/estado-check.json"
escribir_estado() {
  local lista=""
  for p in ${problemas_txt+"${problemas_txt[@]}"}; do
    lista="$lista${lista:+,}\"$(echo "$p" | sed 's/\\/\\\\/g; s/"/\\"/g')\""
  done
  cat > "$ESTADO_JSON" <<JSON
{"ok":$([ "$problemas" -eq 0 ] && echo true || echo false),
 "verificadoEn":"$(date -Is)",
 "archivo":"$(basename "${ARCHIVO:-}")",
 "edadHoras":${EDAD_H:-null},
 "tamanoKb":${SIZE_KB:-null},
 "backupsConservados":${TOTAL:-null},
 "problemas":[$lista]}
JSON
}

ULTIMO="$(find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump' -type f -printf '%T@ %p\n' 2>/dev/null | sort -n | tail -1)"

if [ -z "$ULTIMO" ]; then
  aviso "NO hay ningún backup en $BACKUP_DIR"
  escribir_estado
  echo "--- $problemas problema(s) ---"
  exit 1
fi

TS="${ULTIMO%% *}"
ARCHIVO="${ULTIMO#* }"
EDAD_H=$(( ( $(date +%s) - ${TS%.*} ) / 3600 ))
SIZE_KB=$(( $(stat -c %s "$ARCHIVO") / 1024 ))

echo "Último backup: $(basename "$ARCHIVO")  (${EDAD_H}h, ${SIZE_KB}KB)"

if [ "$EDAD_H" -ge "$MAX_AGE_HOURS" ]; then
  aviso "el backup más reciente tiene ${EDAD_H}h (máximo aceptable: ${MAX_AGE_HOURS}h)"
else
  ok "antigüedad dentro del límite (${MAX_AGE_HOURS}h)"
fi

if [ "$SIZE_KB" -lt "$MIN_SIZE_KB" ]; then
  aviso "el dump pesa ${SIZE_KB}KB, sospechosamente poco (mínimo ${MIN_SIZE_KB}KB)"
else
  ok "tamaño razonable"
fi

if pg_restore --list "$ARCHIVO" >/dev/null 2>&1; then
  TABLAS="$(pg_restore --list "$ARCHIVO" | grep -c 'TABLE DATA' || true)"
  ok "el dump es legible (${TABLAS} tablas con datos)"
  if [ "$TABLAS" -lt 10 ]; then
    aviso "solo ${TABLAS} tablas con datos: el dump podría estar incompleto"
  fi
else
  aviso "el dump NO es legible por pg_restore (corrupto)"
fi

if [ -f "$MIRROR_DIR/$(basename "$ARCHIVO")" ]; then
  ok "existe la copia espejo"
else
  aviso "falta la copia espejo en $MIRROR_DIR"
fi

if [ -f "$BACKUP_DIR/estado.txt" ]; then
  ESTADO_LINEA="$(cat "$BACKUP_DIR/estado.txt")"
  echo "Estado de la última corrida: $ESTADO_LINEA"
  case "$ESTADO_LINEA" in
    *"|ERROR|"*) aviso "la última corrida terminó en ERROR" ;;
    *) ok "la última corrida terminó bien" ;;
  esac
fi

TOTAL="$(find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump' -type f | wc -l)"
echo "Backups conservados: $TOTAL"

escribir_estado

if [ "$problemas" -eq 0 ]; then
  echo "--- backups OK ---"
  exit 0
fi
echo "--- $problemas problema(s) ---"
exit 1
