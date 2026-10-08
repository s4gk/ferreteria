"""E2E: trazabilidad de inventario — lotes (FEFO, vencimiento) y series (garantías).

Comprueba lo que no se puede verificar con tests unitarios: que el saldo por
lote se derive de verdad del kardex, que la venta despache por FEFO y que una
serie vendida quede ligada a su factura (que es de donde sale la garantía).

Se apoya en un producto de usar y tirar creado por la propia prueba, para no
depender de los datos demo ni ensuciarlos.
"""
import time
from decimal import Decimal
from api import Api, check, resumen

a = Api()
sufijo = str(int(time.time()))[-6:]

_, bodegas = a.get("/inventario/bodegas")
bodega = bodegas[0]["id"]
_, udms = a.get("/inventario/udms")
udm = next(u["id"] for u in udms if u["codigo"] == "UND")

# ─────────────────────────── LOTES ───────────────────────────
print("\n── Lotes ──")

st, prod = a.post("/inventario/productos", {
    "sku": f"E2E-LOTE-{sufijo}", "nombre": f"Sellador de prueba {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}], "precioVenta": 10000,
})
if st != 201:
    raise SystemExit(f"no se pudo crear el producto de prueba: {prod}")
pid = prod["id"]

st, r = a.post("/inventario/lotes", {"productoId": pid, "codigo": "L-A"})
check("un producto sin 'maneja lote' no acepta lotes", st == 400, str(r)[:120])

a.patch(f"/inventario/productos/{pid}", {"manejaLote": True})

# Dos lotes: el B vence ANTES que el A, así se comprueba que FEFO mira la fecha
# y no el orden de creación.
_, lote_a = a.post("/inventario/lotes", {"productoId": pid, "codigo": "L-A", "fechaVencimiento": "2027-12-01T00:00:00.000Z"})
_, lote_b = a.post("/inventario/lotes", {"productoId": pid, "codigo": "L-B", "fechaVencimiento": "2026-10-01T00:00:00.000Z"})
check("lotes creados", bool(lote_a.get("id") and lote_b.get("id")))

st, r = a.post("/inventario/lotes", {"productoId": pid, "codigo": "L-A"})
check("el código de lote no se repite dentro del producto", st == 400)

a.post(f"/inventario/lotes/{lote_a['id']}/entradas", {"bodegaId": bodega, "udmId": udm, "cantidad": 30, "costoUnitario": 1000})
a.post(f"/inventario/lotes/{lote_b['id']}/entradas", {"bodegaId": bodega, "udmId": udm, "cantidad": 20, "costoUnitario": 1000})

_, det_a = a.get(f"/inventario/lotes/{lote_a['id']}")
_, det_b = a.get(f"/inventario/lotes/{lote_b['id']}")
check("el saldo del lote se deriva del kardex", det_a["saldoTotal"] == 30 and det_b["saldoTotal"] == 20,
      f"A={det_a['saldoTotal']} B={det_b['saldoTotal']}")

_, disp = a.get(f"/inventario/lotes/disponibles?productoId={pid}&bodegaId={bodega}")
check("los lotes disponibles vienen en orden FEFO", [d["codigo"] for d in disp] == ["L-B", "L-A"],
      str([d["codigo"] for d in disp]))

# Venta SIN indicar lote: debe salir del que vence primero (L-B).
st, venta = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": pid, "udmId": udm, "cantidad": 5, "precioUnitario": 10000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 59500}],
})
check("venta sin elegir lote se registra", st == 201, str(venta)[:150])
_, det_b2 = a.get(f"/inventario/lotes/{lote_b['id']}")
_, det_a2 = a.get(f"/inventario/lotes/{lote_a['id']}")
check("FEFO descontó del lote que vence primero", det_b2["saldoTotal"] == 15, f"L-B={det_b2['saldoTotal']}")
check("el lote de vencimiento lejano quedó intacto", det_a2["saldoTotal"] == 30, f"L-A={det_a2['saldoTotal']}")

# Venta indicando un lote concreto.
st, _ = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": pid, "udmId": udm, "cantidad": 2, "precioUnitario": 10000, "loteId": lote_a["id"]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 23800}],
})
_, det_a3 = a.get(f"/inventario/lotes/{lote_a['id']}")
check("se puede forzar el lote de despacho", st == 201 and det_a3["saldoTotal"] == 28, f"L-A={det_a3['saldoTotal']}")

# Pedir de un lote más de lo que tiene: el anti-sobreventa del kardex no basta
# (el PRODUCTO sí tiene stock en el otro lote), esta es la comprobación propia.
st, r = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": pid, "udmId": udm, "cantidad": 999, "precioUnitario": 10000, "loteId": lote_b["id"]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 1}],
})
check("no se despacha de un lote sin saldo suficiente", st == 409, str(r)[:140])

_, alertas = a.get("/inventario/lotes/alertas?dias=3650")
codigos_alerta = [x["codigo"] for x in alertas["vencidos"] + alertas["porVencer"]]
check("los lotes con saldo aparecen en las alertas de vencimiento",
      "L-A" in codigos_alerta and "L-B" in codigos_alerta, str(codigos_alerta[:6]))

# ─────────────────────────── SERIES ──────────────────────────
print("\n── Series ──")

st, prodS = a.post("/inventario/productos", {
    "sku": f"E2E-SERIE-{sufijo}", "nombre": f"Equipo de prueba {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}], "precioVenta": 100000,
})
sid_prod = prodS["id"]

st, r = a.post("/inventario/series", {"productoId": sid_prod, "bodegaId": bodega, "numeros": ["X-1"]})
check("un producto sin 'maneja serie' no acepta series", st == 400, str(r)[:120])

a.patch(f"/inventario/productos/{sid_prod}", {"manejaSerie": True})

_, ex_antes = a.get(f"/inventario/existencias?productoId={sid_prod}")
antes = sum(Decimal(str(e["cantidad"])) for e in ex_antes if e["bodegaId"] == bodega)

numeros = [f"E2E-{sufijo}-{i}" for i in (1, 2, 3)]
st, cre = a.post("/inventario/series", {"productoId": sid_prod, "bodegaId": bodega, "numeros": numeros, "costoUnitario": 60000})
check("alta de 3 series", st == 201 and cre["cantidad"] == 3, str(cre)[:120])
ids = [c["id"] for c in cre["creadas"]]

_, ex_desp = a.get(f"/inventario/existencias?productoId={sid_prod}")
desp = sum(Decimal(str(e["cantidad"])) for e in ex_desp if e["bodegaId"] == bodega)
check("cada serie entró como una unidad de stock", desp - antes == 3, f"{antes} → {desp}")

st, r = a.post("/inventario/series", {"productoId": sid_prod, "bodegaId": bodega, "numeros": [numeros[0]]})
check("el número de serie no se repite", st == 400, str(r)[:120])

st, r = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": sid_prod, "udmId": udm, "cantidad": 1, "precioUnitario": 100000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 119000}],
})
check("no se vende un producto con serie sin decir cuál", st == 400, str(r)[:140])

st, r = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": sid_prod, "udmId": udm, "cantidad": 2, "precioUnitario": 100000, "serieIds": [ids[0]]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 238000}],
})
check("la cantidad vendida debe coincidir con el nº de series", st == 400, str(r)[:140])

st, venta_s = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": sid_prod, "udmId": udm, "cantidad": 2, "precioUnitario": 100000, "serieIds": ids[:2]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 238000}],
})
check("venta con series se registra", st == 201, str(venta_s)[:150])

_, det = a.get(f"/inventario/series/{numeros[0]}")
check("la serie vendida queda VENDIDA", det["estado"] == "VENDIDA", det["estado"])
check("la serie sabe en qué factura salió (base de la garantía)",
      det["venta"] is not None and det["venta"]["numeroFiscal"],
      det["venta"] and det["venta"]["numeroFiscal"])

st, r = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": sid_prod, "udmId": udm, "cantidad": 1, "precioUnitario": 100000, "serieIds": [ids[0]]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 119000}],
})
check("una serie ya vendida no se puede revender", st == 409, str(r)[:140])

# La tercera sigue disponible: se le da de baja y el stock debe bajar 1.
_, ex1 = a.get(f"/inventario/existencias?productoId={sid_prod}")
c1 = sum(Decimal(str(e["cantidad"])) for e in ex1 if e["bodegaId"] == bodega)
st, baja = a.post(f"/inventario/series/{ids[2]}/baja", {"motivo": "prueba E2E"})
_, ex2 = a.get(f"/inventario/existencias?productoId={sid_prod}")
c2 = sum(Decimal(str(e["cantidad"])) for e in ex2 if e["bodegaId"] == bodega)
check("la baja de una serie descuenta su unidad", st == 201 and c1 - c2 == 1, f"{c1} → {c2}")

# Los productos de prueba se desactivan para no ensuciar el catálogo (no se
# borran: tienen movimientos de kardex y el kardex es append-only).
a.patch(f"/inventario/productos/{pid}", {"activo": False})
a.patch(f"/inventario/productos/{sid_prod}", {"activo": False})

raise SystemExit(resumen())
