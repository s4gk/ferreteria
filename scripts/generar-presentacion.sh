#!/usr/bin/env bash
# Genera el PDF de la presentación comercial desde su fuente HTML.
#
# La fuente es docs/presentacion/presentacion.html y ESA es la que se edita
# (mismo criterio que el manual: si el PDF se hace imprimiendo desde el
# navegador, la fuente se pierde y actualizarlo es rehacerlo).
#
#   scripts/generar-presentacion.sh [salida.pdf]
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
SALIDA="${1:-$RAIZ/Presentacion-ERP-Ferreteria.pdf}"

command -v weasyprint >/dev/null || {
  echo "Falta weasyprint. Instálelo con: pip install --user weasyprint" >&2
  exit 1
}

weasyprint "$RAIZ/docs/presentacion/presentacion.html" "$SALIDA"
echo "Presentación generada: $SALIDA ($(du -h "$SALIDA" | cut -f1))"
