"""E2E: recaudo de cartera + sangrías + arqueo."""
from api import Api, check, resumen
from decimal import Decimal

a = Api()

# ── Punto de partida: una cuenta por cobrar RECIÉN CREADA ──
#
# La prueba se fabrica su propia deuda en vez de engancharse a una factura que
# ya exista: antes apuntaba a "FE-2" y dejó de funcionar en cuanto una corrida
# anterior la dejó pagada. Así es repetible las veces que haga falta.
_, clientes = a.get("/gestion/terceros?rol=cliente")
cliente = next(
    (c for c in clientes if Decimal(str(c.get("limiteCredito") or 0)) >= 100000),
    None,
)
if cliente is None:
    raise SystemExit("no hay ningún cliente con cupo de crédito para montar la prueba")
tid = cliente["id"]

_, cajas0 = a.get("/cajas")
_libre0 = next(c for c in cajas0 if not c["turnoAbierto"])
st, _t0 = a.post("/cajas/turnos/abrir", {"cajaId": _libre0["id"]})
if st != 201:
    raise SystemExit(f"no se pudo abrir turno para preparar la venta: {_t0}")
_bod = _t0["caja"]["bodega"]["id"]
_, _ex = a.get(f"/inventario/existencias?bodegaId={_bod}")
_disp = next(p for p in _ex if Decimal(str(p["cantidad"])) >= 5)
_udm = next(u["udmId"] for u in _disp["producto"]["udms"] if u["esBase"])
st, _venta = a.post("/ventas", {
    "bodegaId": _bod, "turnoCajaId": _t0["id"], "terceroId": tid, "esCredito": True,
    "lineas": [{"productoId": _disp["productoId"], "udmId": _udm,
                "cantidad": 5, "precioUnitario": 10000}],
})
if st != 201:
    raise SystemExit(f"no se pudo crear la venta a crédito: {_venta}")
a.post(f"/cajas/turnos/{_t0['id']}/cerrar", {"totalContado": float(_t0["fondoInicial"])})

_, cxcs = a.get(f"/cartera/cxc?terceroId={tid}")
objetivo = next(c for c in cxcs if c["id"] == _venta["cxc"]["id"])
saldo0 = Decimal(objetivo["saldo"])
print(f"CxC {objetivo['numero']} cliente={objetivo['cliente']} saldo={saldo0}")

_, ec0 = a.get(f"/cartera/estado-cuenta/{tid}")
cartera0 = Decimal(ec0["cliente"]["saldoCartera"])
print(f"saldoCartera del cliente = {cartera0}")

# ── 1. Recibo por transferencia (parcial, imputación FIFO) ──
print("\n1) Recibo TRANSFERENCIA parcial 2000")
st, r = a.post("/cartera/recibos", {"terceroId": tid, "metodo": "TRANSFERENCIA",
                                    "monto": 2000, "referencia": "CONS-991",
                                    "abonos": [{"cxcId": objetivo["id"], "monto": 2000}]})
check("recibo creado", st == 201, str(st))
if st == 201:
    print("   ", r["numero"], "total", r["total"], "abonos", [(x["numero"], x["monto"], x["saldoRestante"], x["estado"]) for x in r["abonos"]])
    check("el saldo bajó exactamente 2000", Decimal(r["abonos"][0]["saldoRestante"]) == saldo0 - 2000, r["abonos"][0]["saldoRestante"])
    check("CxC quedó PARCIAL", r["abonos"][0]["estado"] == "PARCIAL", r["abonos"][0]["estado"])

_, ec1 = a.get(f"/cartera/estado-cuenta/{tid}")
check("saldoCartera del cliente bajó 2000",
      Decimal(ec1["cliente"]["saldoCartera"]) == cartera0 - 2000,
      ec1["cliente"]["saldoCartera"])

# ── 2. Efectivo sin turno de caja abierto → rechazado ──
print("\n2) Recibo EFECTIVO sin turno abierto")
st, r = a.post("/cartera/recibos", {"terceroId": tid, "metodo": "EFECTIVO", "monto": 100})
check("rechaza efectivo sin turno (400)", st == 400, f"{st} {r.get('message') if isinstance(r,dict) else r}")

# ── 3. Sobrepago → rechazado ──
print("\n3) Sobrepago")
st, r = a.post("/cartera/recibos", {"terceroId": tid, "metodo": "TRANSFERENCIA", "monto": 99_999_999})
check("rechaza pago mayor a la deuda (400)", st == 400, f"{st} {r.get('message') if isinstance(r,dict) else r}")

# ── 4. Abrir turno de caja y recaudar en efectivo ──
print("\n4) Turno de caja + recaudo en efectivo")
_, cajas = a.get("/cajas")
libre = next(c for c in cajas if not c["turnoAbierto"])
st, turno = a.post("/cajas/turnos/abrir", {"cajaId": libre["id"]})
check("turno abierto", st == 201, str(st))
tur = turno["id"]
fondo = Decimal(turno["fondoInicial"])
print(f"   caja={libre['nombre']} fondo={fondo}")

st, ef = a.get(f"/cajas/turnos/{tur}/efectivo")
check("efectivo inicial = fondo", Decimal(ef["disponible"]) == fondo, ef["disponible"])

_, cxcs2 = a.get(f"/cartera/cxc?terceroId={tid}")
nuestra = next(c for c in cxcs2 if c["id"] == objetivo["id"])
pend = Decimal(nuestra["saldo"])
# Dirigido a nuestra CxC: con FIFO el dinero podría irse a otra deuda del mismo
# cliente y el arqueo dejaría de cuadrar por razones ajenas a lo que se prueba.
st, r = a.post("/cartera/recibos", {"terceroId": tid, "metodo": "EFECTIVO", "monto": float(pend),
                                    "abonos": [{"cxcId": objetivo["id"], "monto": float(pend)}]})
check("recaudo en efectivo aceptado", st == 201, str(st))
if st == 201:
    print("   ", r["numero"], "total", r["total"], "caja", r["caja"])
    check("CxC quedó PAGADA", r["abonos"][0]["estado"] == "PAGADA", r["abonos"][0]["estado"])

st, ef2 = a.get(f"/cajas/turnos/{tur}/efectivo")
check("el efectivo del turno subió con el recaudo",
      Decimal(ef2["disponible"]) == fondo + pend, f"{ef2['disponible']} recaudo={ef2['recaudoCartera']}")

# ── 5. Sangrías ──
print("\n5) Sangrías")
st, r = a.post(f"/cajas/turnos/{tur}/sangrias", {"monto": 99_999_999, "categoria": "Consignación", "justificacion": "x"})
check("rechaza sacar más de lo que hay (400)", st == 400, f"{st} {r.get('message') if isinstance(r,dict) else r}")

st, r = a.post(f"/cajas/turnos/{tur}/sangrias",
               {"monto": 50000, "categoria": "Consignación banco", "justificacion": "Consignación Bancolombia 4471"})
check("sangría registrada", st == 201, str(st))
if st == 201:
    print("    monto", r["monto"], "restante", r["disponibleRestante"])

st, ef3 = a.get(f"/cajas/turnos/{tur}/efectivo")
check("el efectivo bajó con la sangría",
      Decimal(ef3["disponible"]) == fondo + pend - 50000, ef3["disponible"])

st, sl = a.get(f"/cajas/turnos/{tur}/sangrias")
check("la sangría aparece en el listado del turno", st == 200 and len(sl) == 1, str(len(sl) if isinstance(sl, list) else sl))

# ── 6. Cierre: el arqueo cuadra si cuento exactamente el teórico ──
print("\n6) Cierre de turno (arqueo ciego)")
teorico = fondo + pend - 50000
st, cierre = a.post(f"/cajas/turnos/{tur}/cerrar", {"totalContado": float(teorico)})
check("turno cerrado", st == 201, str(st))
if st == 201:
    res = cierre["resumen"]
    print("   ", res)
    check("teórico incluye el recaudo de cartera", Decimal(res["recaudoCartera"]) == pend, res["recaudoCartera"])
    check("teórico resta la sangría", Decimal(res["sangrias"]) == 50000, res["sangrias"])
    check("diferencia 0 (cuadra)", Decimal(res["diferencia"]) == 0, res["diferencia"])

raise SystemExit(resumen())
