#!/usr/bin/env python3
"""
Carga el catálogo de demostración usando el MISMO endpoint de importación que
usa la pantalla. No hay un camino especial para la demo: si esto funciona, el
cargue masivo del cliente también.

    python3 scripts/demo/cargar-catalogo.py [--simular] [archivo.csv]
"""
import csv
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "e2e"))
from api import Api  # noqa: E402

AQUI = os.path.dirname(os.path.abspath(__file__))
SIMULAR = "--simular" in sys.argv
ARCHIVO = next((a for a in sys.argv[1:] if a.endswith(".csv")), os.path.join(AQUI, "catalogo-ferreteria.csv"))

# Mismo criterio que el parser del navegador: "18.500" son miles, "18.500,50"
# lleva decimal con coma.
def numero(v):
    s = (v or "").strip().replace("$", "").replace(" ", "")
    if not s:
        return None
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    elif s.count(".") >= 1 and len(s.split(".")[-1]) == 3:
        s = s.replace(".", "")
    try:
        return float(s)
    except ValueError:
        return None


IVA = {"19": "GRAVADO_19", "5": "GRAVADO_5", "0": "EXENTO", "exento": "EXENTO", "excluido": "EXCLUIDO"}

filas = []
with open(ARCHIVO, encoding="utf-8") as f:
    for r in csv.DictReader(f, delimiter=";"):
        fila = {"sku": r["sku"].strip(), "nombre": r["nombre"].strip()}
        for csv_col, campo in [("categoria", "categoria"), ("udm", "udm"), ("bodega", "bodega")]:
            if r.get(csv_col, "").strip():
                fila[campo] = r[csv_col].strip()
        if r.get("codigo_barras", "").strip():
            fila["codigoBarras"] = r["codigo_barras"].strip()
        for csv_col, campo in [("precio", "precioVenta"), ("costo", "costo"),
                               ("stock", "stockInicial"), ("minimo", "stockMinimo")]:
            n = numero(r.get(csv_col))
            if n is not None:
                fila[campo] = n
        iva = IVA.get((r.get("iva") or "").strip().lower())
        if iva:
            fila["iva"] = iva
        filas.append(fila)

print(f"{len(filas)} filas leídas de {os.path.basename(ARCHIVO)}")

a = Api()
st, r = a.post("/inventario/productos/importar", {"filas": filas, "confirmar": not SIMULAR})
if st >= 400:
    raise SystemExit(f"falló ({st}): {r}")

print(f"resumen: {r['resumen']}")
for f in r["filas"]:
    if f["accion"] == "error":
        print(f"  ✘ fila {f['fila']} {f['sku']}: {f['motivo']}")
    elif f["avisos"]:
        print(f"  · fila {f['fila']} {f['sku']}: {'; '.join(f['avisos'])}")
print("simulación (nada se aplicó)" if SIMULAR else "catálogo cargado")
