"""E2E: idempotencia, anulación, RBAC, reintento DIAN, reportes netos."""
from api import Api, check, resumen, BASE
from decimal import Decimal
import json, urllib.request, urllib.error

a = Api()

# Claves únicas por corrida: si se reusaran, el backend devolvería (con razón)
# la venta de la corrida anterior y el test dejaría de probar nada.
import uuid
SUFIJO = uuid.uuid4().hex[:8]
CLAVE1 = f"doble-clic-{SUFIJO}"
CLAVE2 = f"otra-venta-{SUFIJO}"

# ── Turno + venta de referencia ──
_, cajas = a.get("/cajas")
libre = next(c for c in cajas if not c["turnoAbierto"])
st, turno = a.post("/cajas/turnos/abrir", {"cajaId": libre["id"]})
if st != 201:
    raise SystemExit(f"turno: {turno}")
tur, bodega = turno["id"], turno["caja"]["bodega"]["id"]

_, ex = a.get(f"/inventario/existencias?bodegaId={bodega}")
disp = ex[0]
pid = disp["productoId"]
udm = next(u["udmId"] for u in disp["producto"]["udms"] if u["esBase"])

# El test consume stock; se repone para que sea repetible.
a.post("/inventario/ajustes", {
    "productoId": pid, "bodegaId": bodega, "udmId": udm,
    "cantidad": 20, "signo": "POSITIVO", "costoUnitario": 18000,
    "motivo": "Reposición para prueba automatizada",
})
_, ex = a.get(f"/inventario/existencias?bodegaId={bodega}")
stock0 = Decimal(str(next(p for p in ex if p["productoId"] == pid)["cantidad"]))
print(f"stock inicial {stock0}")

venta_body = {
    "bodegaId": bodega, "turnoCajaId": tur,
    "lineas": [{"productoId": pid, "udmId": udm, "cantidad": 2, "precioUnitario": 10000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 23800}],
}


def post_con_clave(path, body, clave):
    data = json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, method="POST")
    req.add_header("content-type", "application/json")
    req.add_header("authorization", "Bearer " + a.token)
    req.add_header("Idempotency-Key", clave)
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode())


# ── 1. Idempotencia ──
print("\n1) Idempotencia de POST /ventas")
st1, v1 = post_con_clave("/ventas", venta_body, CLAVE1)
st2, v2 = post_con_clave("/ventas", venta_body, CLAVE1)
check("primera venta creada", st1 == 201, str(st1))
check("segunda devuelve la MISMA venta, no una nueva", v1["id"] == v2["id"], f"{v1['id']} vs {v2['id']}")

_, ex2 = a.get(f"/inventario/existencias?bodegaId={bodega}&productoId={pid}")
stock1 = Decimal(str(next(p for p in ex2 if p["productoId"] == pid)["cantidad"]))
check("el stock bajó UNA sola vez (2 uds)", stock1 == stock0 - 2, f"{stock0} → {stock1}")

st3, v3 = post_con_clave("/ventas", venta_body, CLAVE2)
check("con otra clave sí crea una venta nueva", st3 == 201 and v3["id"] != v1["id"], str(st3))

# ── 2. Anulación ──
print("\n2) Anulación de factura")
st, r = a.post(f"/ventas/{v3['id']}/anular", {"motivo": "Error de digitación"})
mensaje = r.get("message") if isinstance(r, dict) else r
check("rechaza anular una factura ya ACEPTADA por la DIAN", st == 400 and "DIAN" in str(mensaje),
      f"{st} {mensaje}")

# Documento en contingencia: forzamos el estado para probar la ruta permitida
import subprocess
subprocess.run(["psql", "-h", "127.0.0.1", "-p", "5433", "-U", "ferreteria", "-d", "ferreteria",
                "-q", "-c",
                f"UPDATE documento_fiscal SET estado='CONTINGENCIA' WHERE factura_id='{v3['id']}';"],
               env={"PGPASSWORD": "ferreteria", "PATH": "/usr/bin:/bin"}, check=True)

st, anulada = a.post(f"/ventas/{v3['id']}/anular", {"motivo": "Error de digitación"})
check("anula una factura no legalizada", st == 201, str(anulada)[:150])
if st == 201:
    check("queda en estado ANULADA", anulada["estado"] == "ANULADA", anulada["estado"])

_, ex3 = a.get(f"/inventario/existencias?bodegaId={bodega}&productoId={pid}")
stock2 = Decimal(str(next(p for p in ex3 if p["productoId"] == pid)["cantidad"]))
check("la anulación devolvió el stock al kardex", stock2 == stock1, f"{stock1} → {stock2}")

st, r = a.post(f"/ventas/{v3['id']}/anular", {"motivo": "otra vez"})
check("no se puede anular dos veces", st == 400, str(st))

# ── 3. El arqueo ignora la factura anulada ──
print("\n3) Arqueo tras anulación")
st, ef = a.get(f"/cajas/turnos/{tur}/efectivo")
check("el efectivo del turno solo cuenta la venta viva (23.800)",
      Decimal(ef["ventasEfectivo"]) == 23800, ef["ventasEfectivo"])

# ── 4. Reintento DIAN ──
print("\n4) Tablero DIAN / reintento de contingencia")
st, pend = a.get("/facturacion/pendientes")
check("expone los documentos sin legalizar", st == 200, str(st))
if st == 200:
    print(f"    total={pend['total']} vencidos(+48h)={pend['vencidos']}")
    check("reporta el límite legal de 48 h", pend["limiteHoras"] == 48, str(pend["limiteHoras"]))
    st, res = a.post("/facturacion/pendientes/reintentar-todo")
    check("la pasada de reintento corre", st == 201, str(res)[:120])
    if st == 201:
        print("    ", res)

# ── 5. RBAC de /gestion con la cajera ──
print("\n5) RBAC en /gestion (cajera María)")
try:
    m = Api("maria@ferreteria.local", "maria1234")
    for ruta, permitido in [("/gestion/terceros", True), ("/gestion/facturas", True),
                            ("/gestion/cartera", False), ("/gestion/empleados", False),
                            ("/gestion/ordenes-compra", False)]:
        st, _ = m.get(ruta)
        ok = (st == 200) if permitido else (st == 403)
        check(f"{ruta} → {'200' if permitido else '403'}", ok, f"dio {st}")
    st, _ = m.get("/cartera/cxc")
    check("/cartera/cxc bloqueado a la cajera", st == 403, f"dio {st}")
except SystemExit as e:
    print("  (no se pudo probar con María:", e, ")")

# ── 6. Reportes netos de devoluciones ──
print("\n6) Reportes netos")
st, rep = a.get("/reportes/ventas")
check("reporte de ventas responde", st == 200, str(st))
if st == 200:
    t = rep["totales"]
    print(f"    brutas={t['ventasBrutas']:.0f} devoluciones={t['devoluciones']:.0f} netas={t['ventas']:.0f}")
    check("ventas netas = brutas − devoluciones",
          abs(t["ventas"] - (t["ventasBrutas"] - t["devoluciones"])) < 0.01, "")
    check("las devoluciones se reportan aparte", t["devoluciones"] > 0, str(t["devoluciones"]))

st, mg = a.get("/reportes/margen")
check("reporte de margen responde", st == 200, str(mg)[:120])
if st == 200:
    print(f"    ingreso={mg['totales']['ingreso']:.0f} costo={mg['totales']['costo']:.0f} margen={mg['totales']['margenPct']:.1f}%")

st, tp = a.get("/reportes/top-productos")
check("top productos responde", st == 200, str(tp)[:120])

# limpieza
a.post(f"/cajas/turnos/{tur}/cerrar", {"totalContado": 0})
raise SystemExit(resumen())
