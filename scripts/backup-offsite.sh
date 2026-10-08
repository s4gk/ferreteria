#!/usr/bin/env bash
#
# Backup OFF-SITE cifrado de la base de datos.
#
# Encadena: dump verificado (backup-db.sh) → cifrado gpg AES-256 → subida a un
# almacenamiento remoto (rclone o aws). Un backup solo local NO protege contra
# la pérdida del servidor/disco; este lo saca del server y lo cifra en reposo.
#
# Requisitos:
#   - BACKUP_PASSPHRASE  (obligatorio) frase para cifrar/descifrar el dump.
#   - Un uploader configurado:
#       · rclone + BACKUP_REMOTE   (ej. "b2:mi-bucket/ferreteria")  [recomendado]
#       · aws    + BACKUP_S3_URI   (ej. "s3://mi-bucket/ferreteria")
#     Si ninguno está configurado, el dump cifrado queda local y se avisa.
#
# Uso:   BACKUP_PASSPHRASE=... BACKUP_REMOTE=b2:bucket/ruta scripts/backup-offsite.sh
# Cron:  0 4 * * *  BACKUP_PASSPHRASE=... BACKUP_REMOTE=... /home/dev/ferreteria/scripts/backup-offsite.sh >> ... 2>&1
#
# Restaurar:  gpg -d -o restore.dump ferreteria_XXXX.dump.gpg   &&   scripts/restore-db.sh restore.dump
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_DIR="${BACKUP_DIR:-$HOME/.local/ferreteria-backups}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
LOG="$BACKUP_DIR/backup.log"

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') | [offsite] $*" | tee -a "$LOG"; }

mkdir -p "$BACKUP_DIR"

# ── 0) Passphrase obligatoria (jamás subir sin cifrar) ─────────────────────────
if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
  log "ERROR: falta BACKUP_PASSPHRASE. No se sube nada sin cifrar. Aborta."
  echo "Definí BACKUP_PASSPHRASE (frase larga y secreta). Guardala aparte: sin ella el backup es irrecuperable." >&2
  exit 1
fi

# ── 1) Dump local verificado ──────────────────────────────────────────────────
if [ "${RUN_LOCAL:-1}" = "1" ]; then
  log "Generando dump local verificado…"
  "$HERE/backup-db.sh"
fi

DUMP="$(find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump' -type f | sort | tail -n1)"
if [ -z "$DUMP" ]; then
  log "ERROR: no hay ningún dump en $BACKUP_DIR. Aborta."
  exit 1
fi

# ── 2) Cifrado gpg AES-256 ─────────────────────────────────────────────────────
ENC="${DUMP}.gpg"
log "Cifrando $(basename "$DUMP") → $(basename "$ENC")…"
gpg --batch --yes --symmetric --cipher-algo AES256 \
  --passphrase "$BACKUP_PASSPHRASE" -o "$ENC" "$DUMP"

# Verificación: el archivo cifrado se puede abrir con la misma passphrase.
if ! gpg --batch --yes --quiet --decrypt --passphrase "$BACKUP_PASSPHRASE" -o /dev/null "$ENC" 2>/dev/null; then
  log "ERROR: el archivo cifrado no se pudo verificar (descifrado de prueba falló). Se elimina."
  rm -f "$ENC"
  exit 1
fi
log "Cifrado verificado ($(du -h "$ENC" | cut -f1))."

# ── 3) Subida al remoto ────────────────────────────────────────────────────────
SUBIDO=0
if command -v rclone >/dev/null 2>&1 && [ -n "${BACKUP_REMOTE:-}" ]; then
  log "Subiendo con rclone → ${BACKUP_REMOTE}…"
  rclone copy "$ENC" "$BACKUP_REMOTE" && SUBIDO=1
  # Retención remota
  rclone delete --min-age "${RETENTION_DAYS}d" "$BACKUP_REMOTE" 2>/dev/null || true
elif command -v aws >/dev/null 2>&1 && [ -n "${BACKUP_S3_URI:-}" ]; then
  log "Subiendo con aws s3 → ${BACKUP_S3_URI}…"
  aws s3 cp "$ENC" "${BACKUP_S3_URI%/}/$(basename "$ENC")" && SUBIDO=1
else
  log "AVISO: no hay uploader configurado (rclone+BACKUP_REMOTE o aws+BACKUP_S3_URI)."
  log "       El backup cifrado quedó SOLO local en $ENC — todavía NO está off-site."
fi

if [ "$SUBIDO" = "1" ]; then
  log "OK: backup off-site subido y cifrado."
  # Limpieza local del cifrado tras subir (el .dump plano sigue su retención local).
  [ "${KEEP_LOCAL_ENC:-0}" = "1" ] || rm -f "$ENC"
fi

# ── 4) Retención local de los .gpg que hayan quedado ───────────────────────────
find "$BACKUP_DIR" -maxdepth 1 -name 'ferreteria_*.dump.gpg' -type f -mtime "+${RETENTION_DAYS}" -delete 2>/dev/null || true
