"""E2E: trazabilidad de punta a punta y cobro del taller.

Cubre los tres huecos que quedaban entre módulos ya construidos:

  1. la mercancía con lote/serie entra **identificada desde la compra** (antes
     el lote solo se podía abrir por su propio endpoint, así que lo recibido en
     una orden de compra entraba anónimo y el FEFO de la venta no tenía de
     dónde despachar);
  2. una devolución de venta **regresa la serie al stock** (antes la unidad
     quedaba VENDIDA para siempre y no se podía volver a vender) y reingresa al
     lote del que salió;
  3. una orden de taller **se cobra por el POS** sin volver a descontar los
     repuestos, que ya salieron del inventario durante la reparación.

Todo se hace con productos de usar y tirar creados por la propia prueba, para
no depender de los datos demo ni ensuciarlos.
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
_, proveedores = a.get("/gestion/terceros?rol=proveedor")
proveedor = proveedores[0]["id"]
_, clientes = a.get("/gestion/terceros?rol=cliente")
cliente = clientes[0]["id"]


def saldo(producto_id):
    # /inventario/existencias solo filtra por bodega, el producto se filtra aquí.
    _, ex = a.get(f"/inventario/existencias?bodegaId={bodega}")
    return sum(Decimal(str(e["cantidad"])) for e in ex if e["productoId"] == producto_id)


# ═════════════ 1. Recepción de compra con lote y con serie ═════════════
print("\n── Recepción de compra: el lote y la serie entran con la mercancía ──")

_, prod_lote = a.post("/inventario/productos", {
    "sku": f"E2E-RL-{sufijo}", "nombre": f"Sellador comprado {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}], "precioVenta": 20000,
    "manejaLote": True,
})
pid_lote = prod_lote["id"]

_, oc = a.post("/compras/ordenes", {
    "proveedorId": proveedor, "bodegaId": bodega,
    "lineas": [{"productoId": pid_lote, "udmId": udm, "cantidad": 10, "costoUnitario": 12000}],
})
linea_oc = oc["lineas"][0]["id"]

st, r = a.post(f"/compras/ordenes/{oc['id']}/recibir", {
    "lineas": [{"ordenCompraLineaId": linea_oc, "cantidad": 10}],
})
check("recibir un producto con lote sin decir el lote → 400", st == 400, str(r)[:130])

st, rec = a.post(f"/compras/ordenes/{oc['id']}/recibir", {
    "lineas": [{
        "ordenCompraLineaId": linea_oc, "cantidad": 10,
        "lote": {"codigo": f"LOTE-{sufijo}", "fechaVencimiento": "2027-06-30"},
    }],
})
check("recepción con lote nuevo", st == 201, str(rec)[:150])

_, lotes = a.get(f"/inventario/lotes?productoId={pid_lote}")
lote_creado = next((l for l in lotes if l["codigo"] == f"LOTE-{sufijo}"), None)
check("la recepción abrió el lote", lote_creado is not None)
check("el saldo del lote es lo recibido (derivado del kardex)",
      lote_creado and lote_creado["saldoTotal"] == 10, str(lote_creado and lote_creado["saldoTotal"]))

# El objetivo real del punto 1: lo comprado se puede vender por FEFO sin que el
# bodeguero tenga que abrir el lote a mano en otra pantalla.
st, venta_lote = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": pid_lote, "udmId": udm, "cantidad": 3, "precioUnitario": 20000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 71400}],
})
_, lotes2 = a.get(f"/inventario/lotes?productoId={pid_lote}")
saldo_lote = next(l["saldoTotal"] for l in lotes2 if l["codigo"] == f"LOTE-{sufijo}")
check("la venta despacha del lote recibido (FEFO ya tiene de dónde)",
      st == 201 and saldo_lote == 7, f"st={st} saldo={saldo_lote}")

# ── Serie ──
_, prod_serie = a.post("/inventario/productos", {
    "sku": f"E2E-RS-{sufijo}", "nombre": f"Equipo comprado {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}], "precioVenta": 400000,
    "manejaSerie": True,
})
pid_serie = prod_serie["id"]

_, oc2 = a.post("/compras/ordenes", {
    "proveedorId": proveedor, "bodegaId": bodega,
    "lineas": [{"productoId": pid_serie, "udmId": udm, "cantidad": 2, "costoUnitario": 250000}],
})
linea_oc2 = oc2["lineas"][0]["id"]

st, r = a.post(f"/compras/ordenes/{oc2['id']}/recibir", {
    "lineas": [{"ordenCompraLineaId": linea_oc2, "cantidad": 2, "serieNumeros": [f"SN-{sufijo}-1"]}],
})
check("faltan series para las unidades recibidas → 400", st == 400, str(r)[:130])

numeros = [f"SN-{sufijo}-1", f"SN-{sufijo}-2"]
st, rec2 = a.post(f"/compras/ordenes/{oc2['id']}/recibir", {
    "lineas": [{"ordenCompraLineaId": linea_oc2, "cantidad": 2, "serieNumeros": numeros}],
})
check("recepción con series", st == 201, str(rec2)[:150])
check("cada serie recibida es una unidad de stock", saldo(pid_serie) == 2, str(saldo(pid_serie)))

_, serie1 = a.get(f"/inventario/series/{numeros[0]}")
check("la serie queda DISPONIBLE al recibirla", serie1["estado"] == "DISPONIBLE", serie1["estado"])

# El duplicado se prueba contra una orden NUEVA: si se reusa la anterior, la
# recepción falla por "orden ya recibida" y el check pasaría sin probar nada.
_, oc3 = a.post("/compras/ordenes", {
    "proveedorId": proveedor, "bodegaId": bodega,
    "lineas": [{"productoId": pid_serie, "udmId": udm, "cantidad": 1, "costoUnitario": 250000}],
})
st, r = a.post(f"/compras/ordenes/{oc3['id']}/recibir", {
    "lineas": [{"ordenCompraLineaId": oc3["lineas"][0]["id"], "cantidad": 1, "serieNumeros": [numeros[0]]}],
})
check("no se repite un número de serie ya registrado",
      st == 400 and "ya están registradas" in str(r), str(r)[:130])


# ═════════════ 2. Devolución: la serie vuelve al stock ═════════════
print("\n── Devolución de venta: la unidad vuelve a estar disponible ──")

st, venta = a.post("/ventas", {
    "bodegaId": bodega, "terceroId": cliente,
    "lineas": [{"productoId": pid_serie, "udmId": udm, "cantidad": 2,
                "precioUnitario": 400000, "serieIds": [serie1["id"]] + [
                    a.get(f"/inventario/series/{numeros[1]}")[1]["id"]]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 952000}],
})
check("venta de las 2 unidades con serie", st == 201, str(venta)[:160])
factura_id = venta["id"]
serie_b = a.get(f"/inventario/series/{numeros[1]}")[1]

_, detalle = a.get(f"/ventas/{factura_id}")
linea_factura = detalle["lineas"][0]
check("la factura muestra qué series se entregaron",
      len(linea_factura.get("series") or []) == 2, str(linea_factura.get("series"))[:120])
check("las series entregadas se pueden devolver",
      all(s["devolvible"] for s in linea_factura["series"]))

st, r = a.post("/devoluciones", {
    "facturaId": factura_id, "metodoReembolso": "EFECTIVO",
    "lineas": [{"facturaLineaId": linea_factura["id"], "cantidad": 1}],
})
check("devolver un producto con serie sin decir cuál → 400", st == 400, str(r)[:130])

antes = saldo(pid_serie)
st, dev = a.post("/devoluciones", {
    "facturaId": factura_id, "metodoReembolso": "TRANSFERENCIA",
    "lineas": [{"facturaLineaId": linea_factura["id"], "cantidad": 1, "serieIds": [serie1["id"]]}],
})
check("devolución de UNA serie", st == 201, str(dev)[:160])
check("la nota crédito registra la serie que volvió",
      [s["numeroSerie"] for s in dev.get("series", [])] == [numeros[0]], str(dev.get("series")))

_, serie1_desp = a.get(f"/inventario/series/{numeros[0]}")
check("la serie devuelta vuelve a estar DISPONIBLE", serie1_desp["estado"] == "DISPONIBLE", serie1_desp["estado"])
_, serie2_desp = a.get(f"/inventario/series/{numeros[1]}")
check("la serie que NO volvió sigue VENDIDA", serie2_desp["estado"] == "VENDIDA", serie2_desp["estado"])
check("el stock sube exactamente una unidad", saldo(pid_serie) - antes == 1, f"{antes} → {saldo(pid_serie)}")

st, r = a.post("/devoluciones", {
    "facturaId": factura_id, "metodoReembolso": "TRANSFERENCIA",
    "lineas": [{"facturaLineaId": linea_factura["id"], "cantidad": 1, "serieIds": [serie1["id"]]}],
})
check("no se devuelve dos veces la misma serie", st == 400, str(r)[:130])

# La unidad devuelta tiene que poder volver a venderse: ese era el defecto.
st, reventa = a.post("/ventas", {
    "bodegaId": bodega,
    "lineas": [{"productoId": pid_serie, "udmId": udm, "cantidad": 1,
                "precioUnitario": 400000, "serieIds": [serie1["id"]]}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 476000}],
})
check("la unidad devuelta se puede volver a vender", st == 201, str(reventa)[:150])

# El lote también vuelve a su sitio.
st, det_venta_lote = a.get(f"/ventas/{venta_lote['id']}")
linea_lote = det_venta_lote["lineas"][0]
check("la factura recuerda el lote despachado", bool(linea_lote.get("lote")), str(linea_lote.get("lote")))
# Reembolso por transferencia a propósito: el efectivo exigiría un turno de caja
# abierto, que es una condición de la prueba de arqueo, no de esta.
st, dev_lote = a.post("/devoluciones", {
    "facturaId": venta_lote["id"], "metodoReembolso": "TRANSFERENCIA",
    "lineas": [{"facturaLineaId": linea_lote["id"], "cantidad": 1}],
})
_, lotes3 = a.get(f"/inventario/lotes?productoId={pid_lote}")
saldo_lote3 = next(l["saldoTotal"] for l in lotes3 if l["codigo"] == f"LOTE-{sufijo}")
check("lo devuelto reingresa al MISMO lote", st == 201 and saldo_lote3 == 8,
      f"st={st} saldo lote={saldo_lote3} {str(dev_lote)[:110]}")


# ═════════════ 3. Cobro de la orden de taller ═════════════
print("\n── Taller: cobrar la orden por el POS sin descontar dos veces ──")

_, prod_rep = a.post("/inventario/productos", {
    "sku": f"E2E-REP-{sufijo}", "nombre": f"Repuesto {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}],
    "precioVenta": 30000, "stockInicial": 20, "bodegaInicialId": bodega, "costoInicial": 18000,
})
pid_rep = prod_rep["id"]

_, orden = a.post("/servicios", {
    "terceroId": cliente, "equipo": "Pulidora de prueba", "problemaReportado": "No enciende",
})
os_id = orden["id"]

a.patch(f"/servicios/{os_id}", {"estado": "EN_DIAGNOSTICO"})
a.patch(f"/servicios/{os_id}", {"estado": "EN_REPARACION"})

antes_rep = saldo(pid_rep)
a.post(f"/servicios/{os_id}/materiales", {"productoId": pid_rep, "bodegaId": bodega, "udmId": udm, "cantidad": 2})
a.post(f"/servicios/{os_id}/mano-obra", {"descripcion": "Cambio de escobillas", "horas": 1.5, "valorHora": 40000})
tras_consumo = saldo(pid_rep)
check("el repuesto sale del inventario al usarlo en la reparación",
      antes_rep - tras_consumo == 2, f"{antes_rep} → {tras_consumo}")

st, cobro = a.get(f"/servicios/{os_id}/cobro")
check("una orden en reparación todavía no es cobrable", cobro["cobrable"] is False, str(cobro["cobrable"]))

a.patch(f"/servicios/{os_id}", {"estado": "TERMINADA"})
st, cobro = a.get(f"/servicios/{os_id}/cobro")
check("la propuesta de cobro trae repuestos y mano de obra",
      st == 200 and len(cobro["lineas"]) == 2, str([l["tipo"] for l in cobro["lineas"]]))
check("el repuesto se cobra a PRECIO DE VENTA, no al costo",
      any(l["tipo"] == "repuesto" and l["precioUnitario"] == 30000 for l in cobro["lineas"]),
      str([l["precioUnitario"] for l in cobro["lineas"]]))
check("la mano de obra va contra un producto de servicio",
      any(l["tipo"] == "mano_obra" and l["subtotal"] == 60000 for l in cobro["lineas"]),
      str(cobro["lineas"])[:200])
check("sin avisos pendientes (hay producto de servicio y precios)", cobro["avisos"] == [], str(cobro["avisos"]))

total_sin_iva = cobro["subtotal"]
st, factura = a.post("/ventas", {
    "bodegaId": bodega, "terceroId": cliente, "ordenServicioId": os_id,
    "lineas": [{"productoId": l["productoId"], "udmId": l["udmId"], "cantidad": l["cantidad"],
                "precioUnitario": l["precioUnitario"]} for l in cobro["lineas"]],
    "pagos": [{"metodo": "EFECTIVO", "monto": round(total_sin_iva * 1.19, 2)}],
})
check("la orden se cobra por el POS", st == 201, str(factura)[:200])
check("el total factura repuestos + mano de obra",
      Decimal(str(factura["subtotal"])) == Decimal(str(total_sin_iva)),
      f"{factura.get('subtotal')} vs {total_sin_iva}")

check("EL REPUESTO NO SE DESCUENTA DOS VECES", saldo(pid_rep) == tras_consumo,
      f"tras consumo {tras_consumo}, tras facturar {saldo(pid_rep)}")

_, orden2 = a.get(f"/servicios/{os_id}")
check("la orden queda ligada a su factura", orden2["facturaId"] == factura["id"], str(orden2["facturaId"]))
check("una orden ya facturada deja de ser cobrable", orden2["cobrable"] is False)

st, r = a.post("/ventas", {
    "bodegaId": bodega, "terceroId": cliente, "ordenServicioId": os_id,
    "lineas": [{"productoId": pid_rep, "udmId": udm, "cantidad": 1, "precioUnitario": 30000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": 35700}],
})
check("no se cobra dos veces la misma orden", st == 400, str(r)[:130])

_, doc = a.get(f"/ventas/{factura['id']}")
check("la factura del servicio va a la DIAN como cualquier otra",
      doc["documentoFiscal"] and doc["documentoFiscal"]["estado"] in ("ACEPTADO", "CONTINGENCIA", "PENDIENTE_TRANSMISION"),
      str(doc.get("documentoFiscal", {}).get("estado")))

raise SystemExit(resumen())
