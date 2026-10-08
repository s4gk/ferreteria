"""E2E: taller de servicio técnico — ciclo de la orden, repuestos y garantías.

Lo que importa comprobar aquí es que el taller NO sea un agujero por donde el
stock desaparece: cada repuesto sale del kardex, y al quitarlo o al anular la
orden vuelve exactamente a la bodega de la que salió.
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
_, clientes = a.get("/gestion/terceros?rol=cliente")
cliente = clientes[0]["id"]


def stock(pid):
    _, ex = a.get(f"/inventario/existencias?productoId={pid}")
    return sum(Decimal(str(e["cantidad"])) for e in ex if e["bodegaId"] == bodega and e["productoId"] == pid)


# Repuesto propio de la prueba, para que los números sean inequívocos.
_, repuesto = a.post("/inventario/productos", {
    "sku": f"E2E-REP-{sufijo}", "nombre": f"Repuesto de prueba {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}],
    "precioVenta": 20000, "stockInicial": 50, "bodegaInicialId": bodega, "costoInicial": 8000,
})
rid = repuesto["id"]
s0 = stock(rid)
check("repuesto de prueba con stock inicial", s0 == 50, str(s0))

# ─────────────────────── Ciclo de la orden ───────────────────────
print("\n── Ciclo de la orden ──")

st, orden = a.post("/servicios", {
    "terceroId": cliente,
    "equipo": "Pulidora Dewalt DWE4120",
    "problemaReportado": "No enciende y huele a quemado",
})
check("orden creada en RECIBIDA", st == 201 and orden["estado"] == "RECIBIDA", str(orden)[:120])
oid = orden["id"]
check("la orden se numera", orden["numero"].startswith("OS-"), orden["numero"])

# Saltarse pasos no está permitido: RECIBIDA no puede pasar directo a ENTREGADA.
st, r = a.patch(f"/servicios/{oid}", {"estado": "ENTREGADA"})
check("no se puede saltar del ingreso a la entrega", st == 400, str(r)[:130])

st, r = a.patch(f"/servicios/{oid}", {"estado": "EN_DIAGNOSTICO", "diagnostico": "Inducido quemado"})
check("pasa a diagnóstico", st == 200 and r["estado"] == "EN_DIAGNOSTICO", str(r)[:80])
a.patch(f"/servicios/{oid}", {"estado": "EN_REPARACION"})

# ─────────────────────── Repuestos ───────────────────────
print("\n── Repuestos ──")

st, det = a.post(f"/servicios/{oid}/materiales", {"productoId": rid, "bodegaId": bodega, "udmId": udm, "cantidad": 3})
check("repuesto consumido en la orden", st == 201 and len(det["materiales"]) == 1, str(det)[:120])
check("el repuesto salió del inventario", stock(rid) == s0 - 3, f"{s0} → {stock(rid)}")
check("el costo del repuesto queda congelado en la orden",
      det["materiales"][0]["costoUnitario"] == 8000, str(det["materiales"][0]))
check("el total de materiales cuadra", det["totalMateriales"] == 24000, str(det["totalMateriales"]))

st, det = a.post(f"/servicios/{oid}/mano-obra", {"descripcion": "Rebobinado", "horas": 2.5, "valorHora": 40000})
check("mano de obra sumada", st == 201 and det["totalManoObra"] == 100000, str(det["totalManoObra"]))
check("el total de la orden es materiales + mano de obra", det["total"] == 124000, str(det["total"]))

# Quitar un repuesto lo devuelve a la MISMA bodega de la que salió.
mat_id = det["materiales"][0]["id"]
st, det = a.delete(f"/servicios/{oid}/materiales/{mat_id}")
check("quitar el repuesto lo devuelve al inventario", st == 200 and stock(rid) == s0, f"→ {stock(rid)}")
check("la orden queda sin materiales", det["materiales"] == [], str(det["materiales"]))

# Se vuelve a consumir para probar la anulación.
a.post(f"/servicios/{oid}/materiales", {"productoId": rid, "bodegaId": bodega, "udmId": udm, "cantidad": 4})
check("repuesto consumido de nuevo", stock(rid) == s0 - 4, f"→ {stock(rid)}")

# No se puede consumir más de lo que hay en bodega.
st, r = a.post(f"/servicios/{oid}/materiales", {"productoId": rid, "bodegaId": bodega, "udmId": udm, "cantidad": 9999})
check("no se consume un repuesto sin stock", st == 409, str(r)[:130])

# ─────────────────────── Entrega ───────────────────────
print("\n── Entrega y cierre ──")

a.patch(f"/servicios/{oid}", {"estado": "TERMINADA"})
st, r = a.patch(f"/servicios/{oid}", {"estado": "ENTREGADA"})
check("se entrega al cliente", st == 200 and r["estado"] == "ENTREGADA", str(r["estado"]))
st, r = a.post(f"/servicios/{oid}/materiales", {"productoId": rid, "bodegaId": bodega, "udmId": udm, "cantidad": 1})
check("una orden entregada ya no admite repuestos", st == 400, str(r)[:130])
st, r = a.patch(f"/servicios/{oid}", {"estado": "CERRADA"})
check("se cierra la orden", st == 200 and r["estado"] == "CERRADA")
st, r = a.patch(f"/servicios/{oid}", {"estado": "EN_REPARACION"})
check("una orden cerrada ya no cambia de estado", st == 400, str(r)[:130])

# ─────────────────────── Anulación devuelve stock ───────────────────────
print("\n── Anulación ──")

_, orden2 = a.post("/servicios", {"terceroId": cliente, "equipo": "Taladro genérico", "problemaReportado": "Ruido"})
o2 = orden2["id"]
a.patch(f"/servicios/{o2}", {"estado": "EN_DIAGNOSTICO"})
antes_anular = stock(rid)
a.post(f"/servicios/{o2}/materiales", {"productoId": rid, "bodegaId": bodega, "udmId": udm, "cantidad": 6})
check("la segunda orden consumió 6", stock(rid) == antes_anular - 6, f"→ {stock(rid)}")
st, r = a.post(f"/servicios/{o2}/anular", {"motivo": "el cliente se llevó el equipo sin reparar"})
check("la orden queda ANULADA", st == 201 and r["estado"] == "ANULADA", str(r)[:100])
check("anular devuelve TODOS los repuestos al inventario", stock(rid) == antes_anular, f"→ {stock(rid)}")

# ─────────────────────── Garantía sobre una serie ───────────────────────
print("\n── Garantía ligada a la serie vendida ──")

_, equipo = a.post("/inventario/productos", {
    "sku": f"E2E-EQ-{sufijo}", "nombre": f"Equipo con serie {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}], "precioVenta": 500000,
    "manejaSerie": True,
})
eid = equipo["id"]
_, cre = a.post("/inventario/series", {"productoId": eid, "bodegaId": bodega, "numeros": [f"GAR-{sufijo}"], "costoUnitario": 300000})
serie_id = cre["creadas"][0]["id"]

# Se vende, que es la precondición de una garantía real.
st, _ = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": eid, "udmId": udm, "cantidad": 1, "precioUnitario": 500000, "serieIds": [serie_id]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 595000}],
})
check("el equipo con serie se vendió", st == 201)

st, orden3 = a.post("/servicios", {
    "terceroId": cliente, "equipo": f"Equipo con serie {sufijo}",
    "problemaReportado": "Falla a los 2 meses", "serieId": serie_id,
})
check("la orden abre garantía al indicar la serie", st == 201 and orden3["garantia"] is not None, str(orden3.get("garantia"))[:120])
check("la garantía nace ABIERTA", orden3["garantia"]["estado"] == "ABIERTA")

_, ser = a.get(f"/inventario/series/{serie_id}")
check("la serie queda marcada EN_GARANTIA mientras está en el taller",
      ser["estado"] == "EN_GARANTIA", ser["estado"])

o3 = orden3["id"]
a.patch(f"/servicios/{o3}", {"estado": "EN_DIAGNOSTICO"})
a.patch(f"/servicios/{o3}", {"estado": "TERMINADA"})
a.patch(f"/servicios/{o3}", {"estado": "ENTREGADA"})
_, ser2 = a.get(f"/inventario/series/{serie_id}")
check("al entregar, la serie vuelve a VENDIDA", ser2["estado"] == "VENDIDA", ser2["estado"])
_, det3 = a.get(f"/servicios/{o3}")
check("la garantía queda RESUELTA al entregar", det3["garantia"]["estado"] == "RESUELTA", det3["garantia"]["estado"])

_, gars = a.get("/servicios/garantias")
check("la garantía aparece en el listado con su serie",
      any(g["serie"] and g["serie"]["id"] == serie_id for g in gars), f"{len(gars)} garantías")

# Higiene: los productos de prueba se desactivan (tienen kardex, no se borran).
a.patch(f"/inventario/productos/{rid}", {"activo": False})
a.patch(f"/inventario/productos/{eid}", {"activo": False})

raise SystemExit(resumen())
