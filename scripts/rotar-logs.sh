#!/usr/bin/env bash
#
# Rotación de los logs de pm2 de la ferretería.
#
# Los logs de pm2 son append-only y crecen sin tope. Este servidor comparte
# disco con varias aplicaciones y va con carga alta; cuando un disco se llena
# no arranca nada, así que dejar un fichero creciendo indefinidamente es una
# caída anunciada.
#
# Rota por TAMAÑO y conserva unas pocas generaciones comprimidas. Usa
# `copytruncate` (copiar y vaciar en sitio) en vez de mover el fichero: pm2
# mantiene el descriptor abierto y, si se mueve, deja de escribir hasta que se
# reinicie el proceso.
#
# Lo dispara pm2 a diario (app 'ferreteria-rotar-logs'); ver ecosystem.config.js.
#
set -uo pipefail

DIR="${DIR_LOGS:-$HOME/.pm2/logs}"
MAX_BYTES="${MAX_BYTES:-10485760}"   # 10 MB
GENERACIONES="${GENERACIONES:-5}"
PATRON="${PATRON:-ferreteria-*.log}"

[[ -d "$DIR" ]] || { echo "No existe $DIR"; exit 0; }

rotados=0
for f in "$DIR"/$PATRON; do
  [[ -f "$f" ]] || continue
  tam="$(stat -c%s "$f" 2>/dev/null || echo 0)"
  [[ "$tam" -lt "$MAX_BYTES" ]] && continue

  # Desplaza las generaciones: .4.gz -> .5.gz, .3.gz -> .4.gz, …
  for ((i=GENERACIONES-1; i>=1; i--)); do
    [[ -f "$f.$i.gz" ]] && mv -f "$f.$i.gz" "$f.$((i+1)).gz"
  done

  cp "$f" "$f.1" && : > "$f"   # pm2 sigue escribiendo en el mismo inodo
  gzip -f "$f.1"
  echo "[$(date '+%F %T')] rotado $(basename "$f") ($((tam/1024/1024)) MB)"
  rotados=$((rotados + 1))

  rm -f "$f.$((GENERACIONES+1)).gz"
done

# Restos de instancias que ya no existen (p. ej. una instalación de prueba).
find "$DIR" -maxdepth 1 -name "$PATRON" -type f -mtime +30 -size -1k -delete 2>/dev/null || true

echo "[$(date '+%F %T')] rotación terminada: $rotados fichero(s) rotado(s); ocupan $(du -sh "$DIR" 2>/dev/null | cut -f1)"
