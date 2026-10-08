"""E2E: conciliación bancaria — cruzar el extracto del banco con los libros del ERP.

Lo que se comprueba es lo que hace útil el módulo: que solo entre lo que pasa
por banco (el efectivo va al arqueo), que recargar el mismo extracto no lo
duplique, que el cruce automático solo actúe cuando NO hay ambigüedad, y que
una misma plata no se pueda cruzar dos veces.
"""
import time
from decimal import Decimal
from api import Api, check, resumen

a = Api()
sufijo = str(int(time.time()))[-6:]
HOY = time.strftime("%Y-%m-%d")

_, bodegas = a.get("/inventario/bodegas")
bodega = bodegas[0]["id"]
_, udms = a.get("/inventario/udms")
udm = next(u["id"] for u in udms if u["codigo"] == "UND")

# Producto propio para que los montos de la prueba sean únicos e inconfundibles.
_, prod = a.post("/inventario/productos", {
    "sku": f"E2E-CONC-{sufijo}", "nombre": f"Artículo conciliación {sufijo}",
    "udms": [{"udmId": udm, "factor": 1, "esBase": True}],
    "precioVenta": 100000, "stockInicial": 100, "bodegaInicialId": bodega, "costoInicial": 50000,
})
pid = prod["id"]


def vender(monto_unitario, metodo, referencia=None):
    """Venta de contado de 1 unidad por el medio indicado. Devuelve el total."""
    total = Decimal(monto_unitario) * Decimal("1.19")
    pago = {"metodo": metodo, "monto": float(total)}
    if referencia:
        pago["referencia"] = referencia
    st, v = a.post("/ventas", {
        "bodegaId": bodega,
        "lineas": [{"productoId": pid, "udmId": udm, "cantidad": 1, "precioUnitario": monto_unitario}],
        "pagos": [pago],
    })
    if st != 201:
        raise SystemExit(f"no se pudo vender: {v}")
    return float(total)


print("\n── Solo entra al banco lo que no es efectivo ──")

# Los montos DEBEN ser únicos en cada corrida. Las ventas quedan en la base para
# siempre, así que con montos fijos la segunda corrida encontraría dos cobros
# idénticos pendientes y el cruce automático —con razón— se negaría a adivinar
# cuál es cuál. Eso es el comportamiento correcto del producto, pero haría la
# prueba intermitente.
base = max(100000, int(sufijo))
t_transf = vender(base, "TRANSFERENCIA", f"TRF-{sufijo}")
t_datafono = vender(base + 7, "DATAFONO")
t_efectivo = vender(base + 13, "EFECTIVO")

_, pend = a.get("/finanzas/pendientes")
montos_pend = [p["monto"] for p in pend]
check("la venta por transferencia queda pendiente de conciliar", t_transf in montos_pend, str(t_transf))
check("la venta por datáfono queda pendiente de conciliar", t_datafono in montos_pend, str(t_datafono))
check("la venta en EFECTIVO no entra a la conciliación (va al arqueo)",
      t_efectivo not in montos_pend, f"efectivo={t_efectivo}")

print("\n── Carga del extracto ──")

extracto = {"movimientos": [
    {"fecha": HOY, "descripcion": f"ABONO PSE {sufijo}", "monto": t_transf, "referencia": f"TRF-{sufijo}"},
    {"fecha": HOY, "descripcion": f"DATAFONO LOTE {sufijo}", "monto": t_datafono},
    {"fecha": HOY, "descripcion": f"CUOTA MANEJO {sufijo}", "monto": -19900},
]}
st, r = a.post("/finanzas/movimientos", extracto)
check("extracto cargado", st == 201 and r["cargados"] == 3, str(r))

# Recargar el mismo archivo es un accidente común y duplicarlo arruina el cuadre.
st, r2 = a.post("/finanzas/movimientos", extracto)
check("recargar el mismo extracto no duplica nada",
      r2["cargados"] == 0 and r2["duplicadosIgnorados"] == 3, str(r2))

print("\n── Sugerencias y cruce automático ──")

_, sug = a.get("/finanzas/sugerencias")
mios = [s for s in sug if sufijo in s["banco"]["descripcion"]]
check("propone cruce para los dos cobros por banco", len(mios) == 2, f"{len(mios)} sugerencias")

por_ref = [s for s in mios if s["banco"]["referencia"] == f"TRF-{sufijo}"]
check("la coincidencia por referencia es de confianza alta",
      bool(por_ref) and por_ref[0]["confianza"] == "alta",
      por_ref[0]["motivo"] if por_ref else "sin sugerencia")

st, auto = a.post("/finanzas/conciliar-automatico")
check("el cruce automático aplica las coincidencias claras", st == 201 and auto["aplicadas"] >= 2, str(auto))

_, movs = a.get("/finanzas/movimientos")
mios_mov = [m for m in movs if sufijo in m["descripcion"]]
conciliados = [m for m in mios_mov if m["conciliado"]]
check("los dos cobros quedaron conciliados", len(conciliados) == 2, f"{len(conciliados)} de {len(mios_mov)}")
check("cada movimiento conciliado muestra con qué documento cruzó",
      all(m["cruzadoCon"] for m in conciliados), str([m["cruzadoCon"] for m in conciliados])[:150])

cuota = next(m for m in mios_mov if "CUOTA MANEJO" in m["descripcion"])
check("la cuota de manejo del banco NO se cruza con nada (no existe en el ERP)",
      not cuota["conciliado"], str(cuota["conciliado"]))

print("\n── Reglas del cruce ──")

_, pend2 = a.get("/finanzas/pendientes")
check("los cobros ya cruzados salen de pendientes",
      t_transf not in [p["monto"] for p in pend2] and t_datafono not in [p["monto"] for p in pend2])

# Una misma plata no se puede contar dos veces.
cruzado = conciliados[0]
otro_libre = next(m for m in mios_mov if not m["conciliado"])
st, r = a.post(f"/finanzas/movimientos/{otro_libre['id']}/conciliar",
               {"refTipo": cruzado["cruzadoCon"]["tipo"], "refId": cruzado["cruzadoCon"]["id"]})
check("un documento del ERP no se puede cruzar con dos movimientos del banco", st == 409, str(r)[:140])

st, r = a.post(f"/finanzas/movimientos/{cruzado['id']}/conciliar",
               {"refTipo": cruzado["cruzadoCon"]["tipo"], "refId": cruzado["cruzadoCon"]["id"]})
check("un movimiento ya conciliado no se vuelve a conciliar", st == 400, str(r)[:140])

st, r = a.delete(f"/finanzas/movimientos/{cruzado['id']}")
check("no se borra del extracto un movimiento conciliado", st == 400, str(r)[:140])

st, r = a.post(f"/finanzas/movimientos/{cruzado['id']}/desconciliar")
check("se puede deshacer el cruce", st == 201 and r["conciliado"] is False, str(r))
_, pend3 = a.get("/finanzas/pendientes")
check("al deshacer, el documento vuelve a pendientes",
      cruzado["cruzadoCon"]["id"] in [p["id"] for p in pend3])

print("\n── Resumen ──")

_, res = a.get("/finanzas/resumen")
check("el resumen trae banco, libros y diferencia",
      all(k in res for k in ("totalBanco", "totalLibros", "diferencia")), str(res)[:180])
check("la cuota de manejo aparece como banco sin conciliar",
      res["bancoSinConciliar"] >= 1, f"sin conciliar={res['bancoSinConciliar']}")

# Higiene: se borran los movimientos de extracto de esta prueba (los que quedaron
# libres) y se desactiva el producto.
for m in mios_mov:
    a.post(f"/finanzas/movimientos/{m['id']}/desconciliar")
    a.delete(f"/finanzas/movimientos/{m['id']}")
a.patch(f"/inventario/productos/{pid}", {"activo": False})

raise SystemExit(resumen())
