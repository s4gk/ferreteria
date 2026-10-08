"""E2E: la devolución en efectivo sale del arqueo del turno."""
from api import Api, check, resumen
from decimal import Decimal

a = Api()

# Turno limpio
_, cajas = a.get("/cajas")
libre = next(c for c in cajas if not c["turnoAbierto"])
st, turno = a.post("/cajas/turnos/abrir", {"cajaId": libre["id"]})
if st != 201:
    raise SystemExit(f"no se pudo abrir turno: {turno}")
tur, bodega = turno["id"], turno["caja"]["bodega"]["id"]
fondo = Decimal(turno["fondoInicial"])
print(f"turno={tur} caja={libre['nombre']} fondo={fondo}")

# Venta de contado con 4 unidades de algo con stock
_, prods = a.get(f"/inventario/existencias?bodegaId={bodega}")
disp = next(p for p in prods if Decimal(str(p["cantidad"])) >= 4)
pid = disp["productoId"]
udm = next(u["udmId"] for u in disp["producto"]["udms"] if u["esBase"])
st, venta = a.post("/ventas", {
    "bodegaId": bodega, "turnoCajaId": tur,
    "lineas": [{"productoId": pid, "udmId": udm, "cantidad": 4, "precioUnitario": 10000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 47600}],
})
check("venta de contado creada", st == 201, str(venta)[:200])
total_venta = Decimal(venta["total"])
print(f"venta total={total_venta} estado={venta['estado']}")

st, ef = a.get(f"/cajas/turnos/{tur}/efectivo")
check("el efectivo subió con la venta", Decimal(ef["ventasEfectivo"]) == total_venta, ef["ventasEfectivo"])

# ── Devolver 2 de las 4 unidades ──
_, det = a.get(f"/ventas/{venta['id']}")
linea = det["lineas"][0]

print("\n1) Devolución sin decir cómo se reembolsa")
st, r = a.post("/devoluciones", {"facturaId": venta["id"],
                                 "lineas": [{"facturaLineaId": linea["id"], "cantidad": 2}]})
check("exige indicar el medio del reembolso (400)", st == 400,
      f"{st} {r.get('message') if isinstance(r, dict) else r}")

print("\n2) Devolución con reembolso en efectivo")
st, dev = a.post("/devoluciones", {"facturaId": venta["id"], "motivo": "Producto defectuoso",
                                   "metodoReembolso": "EFECTIVO",
                                   "lineas": [{"facturaLineaId": linea["id"], "cantidad": 2}]})
check("devolución creada", st == 201, str(dev)[:200])
if st == 201:
    reembolso = Decimal(dev["montoReembolso"])
    print(f"   NC total={dev['total']} reembolso={reembolso} metodo={dev['metodoReembolso']} turno={dev['turnoCajaId']}")
    check("el reembolso es la mitad de la venta", reembolso == total_venta / 2, str(reembolso))
    check("quedó ligada al turno", dev["turnoCajaId"] == tur, str(dev["turnoCajaId"]))

st, ef2 = a.get(f"/cajas/turnos/{tur}/efectivo")
print("   efectivo:", ef2)
check("el arqueo resta la devolución", Decimal(ef2["devoluciones"]) == total_venta / 2, ef2["devoluciones"])
check("disponible = fondo + venta − devolución",
      Decimal(ef2["disponible"]) == fondo + total_venta - total_venta / 2, ef2["disponible"])

print("\n3) Cierre")
teorico = fondo + total_venta - total_venta / 2
st, cierre = a.post(f"/cajas/turnos/{tur}/cerrar", {"totalContado": float(teorico)})
check("cierra sin diferencia", st == 201 and Decimal(cierre["resumen"]["diferencia"]) == 0,
      str(cierre["resumen"]) if st == 201 else str(cierre))

raise SystemExit(resumen())
