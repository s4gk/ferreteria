#!/usr/bin/env bash
#
# Backup de la base de datos de ferretería (PostgreSQL).
#
# - Formato custom comprimido de pg_dump (-Fc): permite restauración selectiva
#   y paralela con pg_restore.
# - Verifica cada dump recién creado con `pg_restore --list` (detecta un dump
#   truncado o corrupto antes de confiar en él).
# - Copia espejo en un segundo directorio (protege de un borrado accidental;
#   NO sustituye una copia fuera del servidor, ver README-backups.md).
# - Retención: borra dumps con más de RETENTION_DAYS días, pero CONSERVA el
#   primero de cada mes (histórico mensual).
# - Deja el resultado en estado.txt para que un chequeo externo pueda alertar.
#
# Modo watchdog:
#   SOLO_SI_HACE_FALTA=1 scripts/backup-db.sh
#   No hace nada si ya hay un backup de menos de MAX_AGE_HOURS horas. Sirve para
#   correrlo cada hora: si la corrida nocturna se saltó (máquina cargada, cron
#   atrasado, servidor apagado), la siguiente hora lo recupera solo.
#
# Uso:   scripts/backup-db.sh
# Cron:  0 3 * * *   /home/dev/ferreteria/scripts/backup-db.sh >> ... 2>&1
#        30 * * * *  SOLO_SI_HACE_FALTA=1 /home/dev/ferreteria/scripts/backup-db.sh >> ... 2>&1
#
set -euo pipefail

# ── Parámetros (sobrescribibles por entorno) ──────────────────────────────
PGHOST="${PGHOST:-127.0.0.1}"
PGPORT="${PGPORT:-5433}"
PGUSER="${PGUSER:-ferreteria}"
PGDATABASE="${PGDATABASE:-ferreteria}"
export PGPASSWORD="${PGPASSWORD:-ferreteria}"

BACKUP_DIR="${BACKUP_DIR:-$HOME/.local/ferreteria-backups}"
MIRROR_DIR="${MIRROR_DIR:-$HOME/.local/ferreteria-backups-espejo}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
MAX_AGE_HOURS="${MAX_AGE_HOURS:-26}"
SOLO_SI_HACE_FALTA="${SOLO_SI_HACE_FALTA:-0}"

STAMP="$(date +%Y%m%d_%H%M%S)"
OUT="$BACKUP_DIR/ferreteria_${STAMP}.dump"
LOG="$BACKUP_DIR/backup.log"
ESTADO="$BACKUP_DIR/estado.txt"
LOCK="$BACKUP_DIR/.backup.lock"

mkdir -p "$BACKUP_DIR" "$MIRROR_DIR"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') | $*" | tee -a "$LOG"; }

estado() { # estado <OK|ERROR> <mensaje>
  printf '%s|%s|%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" "$2" > "$ESTADO"
}

fallo() {
  log "ERROR: $1"
  estado ERROR "$1"
  exit 1
}

# ── Un solo backup a la vez ───────────────────────────────────────────────
# El servidor va cargado: una corrida lenta no debe solaparse con la siguiente.
exec 9>"$LOCK"
if ! flock -n 9; then
  log "Ya hay un backup en curso; esta corrida se omite."
  exit 0
fi

# ── Watchdog: ¿hace falta? ────────────────────────────────────────────────
ULTIMO="$(find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump' -type f -printf '%T@\n' 2>/dev/null | sort -n | tail -1)"
if [ -n "$ULTIMO" ]; then
  EDAD_H=$(( ( $(date +%s) - ${ULTIMO%.*} ) / 3600 ))
else
  EDAD_H=99999
fi

if [ "$SOLO_SI_HACE_FALTA" = "1" ]; then
  if [ "$EDAD_H" -lt "$MAX_AGE_HOURS" ]; then
    exit 0 # backup reciente, nada que hacer (silencioso: corre cada hora)
  fi
  log "WATCHDOG: el último backup tiene ${EDAD_H}h (límite ${MAX_AGE_HOURS}h). Recuperando la corrida perdida."
fi

# ── Dump ──────────────────────────────────────────────────────────────────
log "Iniciando backup de ${PGDATABASE}@${PGHOST}:${PGPORT} → ${OUT}"
if ! pg_dump -Fc -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -f "$OUT"; then
  rm -f "$OUT"
  fallo "pg_dump falló (se eliminó el archivo parcial)."
fi

# ── Verificación de integridad ─────────────────────────────────────────────
if ! pg_restore --list "$OUT" >/dev/null 2>&1; then
  rm -f "$OUT"
  fallo "el dump no pasa pg_restore --list (corrupto). Se eliminó."
fi

SIZE="$(du -h "$OUT" | cut -f1)"
log "OK: backup creado y verificado (${SIZE})."

# ── Fotos de producto ──────────────────────────────────────────────────────
# Las fotos NO están en la base (un dump con imágenes dentro pasa de 800 KB a
# cientos de megas, y esto corre cada hora): en la tabla solo va el nombre del
# archivo. Así que se respaldan aparte, o restaurar el dump dejaría el catálogo
# con todos los productos apuntando a ficheros que ya no existen.
IMAGENES_DIR="${IMAGENES_DIR:-$HOME/.local/ferreteria-imagenes}"
if [ -d "$IMAGENES_DIR" ] && [ -n "$(ls -A "$IMAGENES_DIR" 2>/dev/null)" ]; then
  IMG_OUT="$BACKUP_DIR/imagenes_${STAMP}.tar.gz"
  if tar -czf "$IMG_OUT" -C "$IMAGENES_DIR" . 2>/dev/null; then
    log "Fotos de producto respaldadas ($(du -h "$IMG_OUT" | cut -f1))."
    cp -f "$IMG_OUT" "$MIRROR_DIR/" 2>/dev/null || true
  else
    log "AVISO: no se pudieron respaldar las fotos de producto."
  fi
fi

# ── Copia espejo ───────────────────────────────────────────────────────────
if cp -f "$OUT" "$MIRROR_DIR/"; then
  log "Copia espejo en ${MIRROR_DIR}."
else
  log "AVISO: no se pudo escribir la copia espejo en ${MIRROR_DIR}."
fi

# ── Retención (conservando el primero de cada mes) ─────────────────────────
BORRADOS=0
while IFS= read -r viejo; do
  # ferreteria_YYYYMMDD_HHMMSS.dump → día del mes
  base="$(basename "$viejo")"
  dia="${base:17:2}"
  [ "$dia" = "01" ] && continue # histórico mensual: no se borra
  rm -f "$viejo" && BORRADOS=$((BORRADOS + 1))
done < <(find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump' -type f -mtime "+${RETENTION_DAYS}")

# Los tar de fotos siguen la MISMA regla. Sin esto se acumularían para siempre:
# la retención de arriba solo mira los .dump.
while IFS= read -r viejo; do
  # imagenes_YYYYMMDD_HHMMSS.tar.gz → día del mes
  base="$(basename "$viejo")"
  dia="${base:15:2}"
  [ "$dia" = "01" ] && continue
  rm -f "$viejo" && BORRADOS=$((BORRADOS + 1))
done < <(find "$BACKUP_DIR" -maxdepth 1 -name 'imagenes_*.tar.gz' -type f -mtime "+${RETENTION_DAYS}")

if [ "$BORRADOS" -gt 0 ]; then
  log "Retención: se eliminaron ${BORRADOS} backup(s) de más de ${RETENTION_DAYS} días (se conservan los del día 1)."
fi

TOTAL="$(find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump' -type f | wc -l)"
log "Backups vigentes: ${TOTAL}."
estado OK "backup ${STAMP} (${SIZE}), ${TOTAL} vigentes"
