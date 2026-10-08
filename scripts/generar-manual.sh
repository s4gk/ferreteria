#!/usr/bin/env bash
# Genera el PDF del manual desde su fuente HTML.
#
# La fuente vive en docs/manual/manual.html y ESA es la que se edita. El PDF de
# la versión anterior se había generado imprimiendo desde el navegador y su
# fuente no quedó en el repo, así que actualizarlo era rehacerlo entero.
#
#   scripts/generar-manual.sh
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
SALIDA="${1:-$RAIZ/Manual-ERP-Ferreteria.pdf}"

command -v weasyprint >/dev/null || {
  echo "Falta weasyprint. Instálelo con: pip install --user weasyprint" >&2
  exit 1
}

weasyprint "$RAIZ/docs/manual/manual.html" "$SALIDA"
echo "Manual generado: $SALIDA ($(du -h "$SALIDA" | cut -f1))"
