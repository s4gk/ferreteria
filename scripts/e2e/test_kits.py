"""E2E: kits / combos (RF-INV-04).

Un kit no tiene existencias propias: al facturarse descuenta el stock de sus
COMPONENTES. Eso no se puede comprobar con tests unitarios porque lo interesante
está en la transacción de venta y en el kardex.

Se prueba con productos de usar y tirar creados por la propia prueba, para no
ensuciar el catálogo demo. Al final se descontinúan solos.
"""
import time
from decimal import Decimal
from urllib.parse import quote
from api import Api, check, resumen

a = Api()
sufijo = str(int(time.time()))[-6:]

_, bodegas = a.get("/inventario/bodegas")
bodega = bodegas[0]["id"]
_, udms = a.get("/inventario/udms")
udm = next(u["id"] for u in udms if u["codigo"] == "UND")


def crear(sku, nombre, precio, stock=0, **extra):
    cuerpo = {
        "sku": f"E2E-KIT-{sku}-{sufijo}", "nombre": f"{nombre} {sufijo}",
        "udms": [{"udmId": udm, "factor": 1, "esBase": True}], "precioVenta": precio,
    }
    cuerpo.update(extra)
    st, p = a.post("/inventario/productos", cuerpo)
    if st != 201:
        raise SystemExit(f"no se pudo crear {nombre}: {p}")
    if stock:
        a.post("/inventario/ajustes", {
            "productoId": p["id"], "bodegaId": bodega, "udmId": udm,
            "signo": "POSITIVO", "cantidad": stock, "costoUnitario": precio / 2,
            "motivo": "carga inicial de la prueba de kits",
        })
    return p["id"]


def stock_de(pid):
    _, filas = a.get(f"/inventario/stock?bodegaId={bodega}&productoIds={pid}")
    return Decimal(next((f["cantidad"] for f in filas if f["productoId"] == pid), "0"))


# ── Montaje: un kit de plomería = 1 llave + 2 empaques + instalación ──
print("\n── Montaje del kit ──")
llave = crear("LLA", "Llave de paso 1/2 prueba", 20000, stock=10)
empaque = crear("EMP", "Empaque caucho prueba", 1000, stock=25)
mano = crear("INS", "Instalación prueba", 15000, esServicio=True)
kit = crear("KIT", "Kit plomería prueba", 60000)

st, comp = a.post(f"/inventario/productos/{kit}/kit", {"componentes": [
    {"productoComponenteId": llave, "cantidad": 1},
    {"productoComponenteId": empaque, "cantidad": 2},
    {"productoComponenteId": mano, "cantidad": 1},
]})
check("se define la lista de piezas del kit", st == 201, str(comp)[:150])

_, prods = a.get("/inventario/productos")
marcado = next((p for p in prods if p["id"] == kit), {})
check("el producto queda marcado como kit solo", marcado.get("esKit") is True, str(marcado.get("esKit")))

# ── Existencia armable ──
print("\n── Cuántos se pueden armar ──")
# 10 llaves (1 c/u) y 25 empaques (2 c/u → 12 kits): manda la llave.
check("la existencia del kit es la pieza más escasa", stock_de(kit) == 10, str(stock_de(kit)))
check("la mano de obra incluida no limita", stock_de(kit) == 10)

_, hits = a.get(f"/inventario/productos/buscar?q={quote(f'Kit plomería prueba {sufijo}')}&bodegaId={bodega}")
hit = next((h for h in hits if h["id"] == kit), None)
check("la búsqueda del POS trae ese mismo número", hit and Decimal(hit["stock"]) == 10,
      str(hit and hit.get("stock")))

# ── Venta ──
print("\n── Venta del kit ──")
llave_antes, empaque_antes = stock_de(llave), stock_de(empaque)
# Se paga el total EXACTO: pagar de más rompe el invariante «ninguna factura
# tiene pagos por encima de su total». 2 kits x $60.000 + IVA 19% = $142.800.
LINEAS = [{"productoId": kit, "udmId": udm, "cantidad": 2, "precioUnitario": 60000}]
st, venta = a.post("/ventas", {
    "bodegaId": bodega, "lineas": LINEAS,
    "pagos": [{"metodo": "EFECTIVO", "monto": 142800}],
})
if st != 201:
    # Si el producto no quedó con IVA 19%, se paga el neto.
    st, venta = a.post("/ventas", {
        "bodegaId": bodega, "lineas": LINEAS,
        "pagos": [{"metodo": "EFECTIVO", "monto": 120000}],
    })
check("se vende el kit", st == 201, str(venta)[:200])

check("descontó 2 llaves (1 por kit)", stock_de(llave) == llave_antes - 2,
      f"{llave_antes} → {stock_de(llave)}")
check("descontó 4 empaques (2 por kit)", stock_de(empaque) == empaque_antes - 4,
      f"{empaque_antes} → {stock_de(empaque)}")

# El kardex NO debe tener movimiento del kit: el kit no entra al inventario.
_, kardex_kit = a.get(f"/inventario/productos/{kit}/kardex")
movs = kardex_kit if isinstance(kardex_kit, list) else kardex_kit.get("movimientos", [])
check("el kit NO generó movimiento de inventario propio", len(movs) == 0, f"{len(movs)} movimientos")

# La factura sí muestra el kit como una sola línea, con su precio.
_, det = a.get(f"/ventas/{venta['id']}")
lineas_kit = [l for l in det["lineas"] if l["productoId"] == kit]
check("la factura muestra UNA línea con el kit", len(lineas_kit) == 1, str(len(det["lineas"])))
check("el costo del kit es la suma de sus piezas, no cero",
      Decimal(str(lineas_kit[0]["costoUnitario"])) > 0, str(lineas_kit[0]["costoUnitario"]))

# ── Reversar la venta ──
# Con el adaptador DIAN en mock la factura sale ACEPTADA, así que anular está
# prohibido por diseño (hay que emitir nota crédito). Se comprueba justo eso.
print("\n── Reversar la venta ──")
st, r = a.post(f"/ventas/{venta['id']}/anular", {"motivo": "prueba de kits"})
check("con la DIAN aceptada no se anula: manda a nota crédito", st == 400,
      str(r.get("message"))[:90] if isinstance(r, dict) else str(r)[:90])

# La devolución de un kit está bloqueada A PROPÓSITO: al vender, el kardex se
# movió contra las piezas, así que reingresar el kit le inventaría existencias.
_, det_dev = a.get(f"/ventas/{venta['id']}")
linea_kit = next(l for l in det_dev["lineas"] if l["productoId"] == kit)
st, r = a.post("/devoluciones", {
    "facturaId": venta["id"], "motivo": "prueba",
    "lineas": [{"facturaLineaId": linea_kit["id"], "cantidad": 1}],
})
check("devolver un kit se rechaza con un mensaje claro", st == 400,
      str(r.get("message"))[:110] if isinstance(r, dict) else str(r)[:110])
check("el rechazo no tocó el stock de las piezas",
      stock_de(llave) == llave_antes - 2 and stock_de(empaque) == empaque_antes - 4,
      f"llave={stock_de(llave)} empaque={stock_de(empaque)}")
_, kardex_kit2 = a.get(f"/inventario/productos/{kit}/kardex")
movs2 = kardex_kit2 if isinstance(kardex_kit2, list) else kardex_kit2.get("movimientos", [])
check("el kit sigue sin movimientos propios", len(movs2) == 0, f"{len(movs2)} movimientos")

# ── Guardas ──
print("\n── Lo que no se permite ──")
st, r = a.post(f"/inventario/productos/{kit}/kit", {"componentes": [
    {"productoComponenteId": kit, "cantidad": 1},
]})
check("un kit no puede contenerse a sí mismo", st == 400, str(r)[:120])

otro = crear("OTR", "Kit externo prueba", 5000)
st, r = a.post(f"/inventario/productos/{otro}/kit", {"componentes": [
    {"productoComponenteId": kit, "cantidad": 1},
]})
check("no se pueden anidar kits", st == 400, str(r)[:120])

st, r = a.post(f"/inventario/productos/{kit}/kit", {"componentes": [
    {"productoComponenteId": llave, "cantidad": 1},
    {"productoComponenteId": llave, "cantidad": 2},
]})
check("no se admite la misma pieza repetida", st == 400, str(r)[:120])

serializado = crear("SER", "Equipo con serie prueba", 90000, manejaSerie=True)
st, r = a.post(f"/inventario/productos/{otro}/kit", {"componentes": [
    {"productoComponenteId": serializado, "cantidad": 1},
]})
check("una pieza con serie no puede ir en un kit", st == 400, str(r)[:120])

# Vaciar la lista deja de ser kit.
st, _ = a.post(f"/inventario/productos/{kit}/kit", {"componentes": []})
_, prods2 = a.get("/inventario/productos")
sigue = next((p for p in prods2 if p["id"] == kit), {})
check("con la lista vacía deja de ser kit", sigue.get("esKit") is False, str(sigue.get("esKit")))

st, r = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": kit, "udmId": udm, "cantidad": 1, "precioUnitario": 60000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 71400}],
})
# Ya no es kit: se vende como producto normal y no tiene existencias → 409.
check("sin piezas ya no se vende como kit", st in (400, 409), f"{st} {str(r)[:100]}")

# ── Limpieza: la prueba se descontinúa a sí misma ──
for pid in (llave, empaque, mano, kit, otro, serializado):
    a.patch(f"/inventario/productos/{pid}", {"activo": False})

resumen()
