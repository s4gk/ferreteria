"""
E2E: el POS avisa del faltante ANTES del cobro.

El fallo que corrige: el cajero armaba el carrito entero y solo al ir a pagar
—con el cliente enfrente— la venta reventaba con 409 por falta de existencias.
Ahora la búsqueda devuelve el saldo de la sede y el carrito lo consulta, así
que el aviso aparece al agregar.

Lo que se prueba es que **el número que ve el cajero es el mismo que aplica el
kardex**: si la búsqueda dice "hay N", vender N pasa y vender N+1 falla. Si esos
dos números se separaran, el aviso del POS sería decorativo.
"""
from decimal import Decimal

from api import Api, check, resumen

a = Api()

# Se abre el turno en la caja de la sede QUE TIENE MERCANCÍA, no en la primera
# caja libre. El corredor de la batería cierra los turnos colgados antes de
# empezar, así que «la primera libre» era siempre la misma —Aguazul, con un
# solo producto con saldo— y la prueba moría más abajo con «no hay un producto
# simple con saldo ≥2» sin llegar a comprobar nada. En una demo el stock no
# está repartido por igual entre las sedes.
_, cajas = a.get("/cajas")
_, existencias = a.get("/inventario/existencias")
surtido = {}
for e in existencias:
    if Decimal(str(e["cantidad"])) > 0:
        surtido[e["bodegaId"]] = surtido.get(e["bodegaId"], 0) + 1
libres = [c for c in cajas if not c["turnoAbierto"]]
if not libres:
    raise SystemExit("no hay ninguna caja libre para abrir turno")
libre = max(libres, key=lambda c: surtido.get(c["bodega"]["id"], 0))
st, turno = a.post("/cajas/turnos/abrir", {"cajaId": libre["id"]})
if st != 201:
    raise SystemExit(f"no se pudo abrir turno: {turno}")
tur = turno["id"]
bodega = turno["caja"]["bodega"]["id"]
print(f"turno={tur} sede={turno['caja']['bodega']['nombre']}")

print("\n1) La búsqueda sugiere desde dos letras")
st, r2 = a.get("/inventario/productos/buscar?q=ce&limit=8")
check("dos letras ya devuelven sugerencias", st == 200 and len(r2) > 0, f"{len(r2)} resultados")

st, orden = a.get("/inventario/productos/buscar?q=to&limit=8")
primeros = [p["nombre"] for p in orden[:3]]
check("lo que EMPIEZA por el término va primero",
      orden and orden[0]["nombre"].lower().startswith("to"), str(primeros))

st, multi = a.get("/inventario/productos/buscar?q=mart%2016&limit=8")
check("busca por palabras sueltas ('mart 16')", st == 200 and len(multi) > 0,
      str([p["nombre"] for p in multi]))

st, vacio = a.get("/inventario/productos/buscar?q=%20&limit=8")
check("la búsqueda vacía no vuelca el catálogo", vacio == [], str(vacio)[:80])

print("\n2) La búsqueda trae el saldo de la sede")
st, sin_bod = a.get("/inventario/productos/buscar?q=ce&limit=5")
check("sin bodegaId no viene stock", all("stock" not in p for p in sin_bod))

st, con_bod = a.get(f"/inventario/productos/buscar?q=ce&limit=5&bodegaId={bodega}")
check("con bodegaId todos traen stock", st == 200 and all("stock" in p for p in con_bod),
      str([(p["nombre"][:18], p.get("stock")) for p in con_bod]))

print("\n3) El endpoint que consulta el carrito")
ids = [p["id"] for p in con_bod]
st, filas = a.get(f"/inventario/stock?bodegaId={bodega}&productoIds={','.join(ids)}")
check("/inventario/stock responde", st == 200, str(filas)[:120])
por_id = {f["productoId"]: Decimal(f["cantidad"]) for f in filas}
check("coincide con el stock que devolvió la búsqueda",
      all(por_id.get(p["id"], Decimal(0)) == Decimal(p["stock"]) for p in con_bod))

st, nada = a.get(f"/inventario/stock?bodegaId={bodega}&productoIds=no-existe")
check("un producto sin saldo no inventa una fila", nada == [], str(nada)[:80])

print("\n4) La rejilla del mostrador (POS táctil)")
st, sin_bod_r = a.get("/inventario/mostrador?limit=6")
check("/inventario/mostrador responde", st == 200 and isinstance(sin_bod_r, list),
      str(sin_bod_r)[:120])
check("sin bodegaId no viene stock", all("stock" not in p for p in sin_bod_r))

st, rej = a.get(f"/inventario/mostrador?limit=6&bodegaId={bodega}")
check("con bodegaId todos traen stock", st == 200 and all("stock" in p for p in rej),
      str([(p["nombre"][:18], p.get("stock")) for p in rej]))
check("respeta el limit", len(rej) <= 6, f"{len(rej)} productos")

# La ficha de la rejilla pinta precio y saldo, y al tocarla el POS necesita la
# UDM base para armar la línea. Sin `udms` el producto entraría al carrito con
# udmId vacío y la venta moriría en el cobro, que es donde peor se nota.
check("cada producto trae precio y UDM base",
      all(p.get("precioVenta") is not None and any(u["esBase"] for u in p.get("udms", []))
          for p in rej),
      str([p["nombre"] for p in rej if not any(u["esBase"] for u in p.get("udms", []))]))
check("solo productos activos", all(p.get("activo") for p in rej))

# Sin categoría son los MÁS VENDIDOS: el orden es el dato, no un capricho.
# `findMany` con un `in` no conserva el orden de los ids, así que dos llamadas
# seguidas tienen que devolver la misma secuencia.
st, otra = a.get(f"/inventario/mostrador?limit=6&bodegaId={bodega}")
check("el orden del ranking es estable entre llamadas",
      [p["id"] for p in otra] == [p["id"] for p in rej])

st, todas = a.get("/inventario/categorias")
st, cats = a.get("/inventario/categorias?soloConActivos=1")
check("los chips del mostrador son un subconjunto del catálogo",
      st == 200 and {c["id"] for c in cats} <= {c["id"] for c in todas},
      f"{len(cats)} de {len(todas)}")

hijos = {}
for c in todas:
    if c.get("padreId"):
        hijos.setdefault(c["padreId"], []).append(c["id"])

# NINGÚN chip puede ser un callejón sin salida. Esto es lo que vigila que la
# basura de la propia batería —`test_config_catalogo` crea una categoría por
# corrida y no la recoge— no se cuele en el mostrador.
vacias, surtidos = [], {}
for c in cats:
    # limit=60 (el tope del endpoint) y no 8: con el corte bajo todas las
    # categorías empatan y la comprobación del orden pasa sin comprobar nada.
    st, muestra = a.get(f"/inventario/mostrador?limit=60&bodegaId={bodega}&categoriaId={c['id']}")
    surtidos[c["id"]] = muestra
    if not muestra:
        vacias.append(c["nombre"])
check("ningún chip lleva a una rejilla vacía", not vacias, str(vacias))

st, sobrantes = a.get("/inventario/categorias?soloConActivos=1")
check("las categorías de prueba quedan fuera del mostrador",
      not [c for c in sobrantes if "E2E" in c["nombre"]],
      str([c["nombre"] for c in sobrantes if "E2E" in c["nombre"]]))

# El orden ES el dato: los chips se recorren en horizontal y lo que se ve sin
# desplazar tiene que ser lo más surtido.
tam = [len(surtidos[c["id"]]) for c in cats]
check("vienen ordenadas de más surtida a menos",
      tam == sorted(tam, reverse=True),
      str(list(zip([c["nombre"][:16] for c in cats], tam))))

if not cats:
    raise SystemExit("ninguna categoría tiene productos activos")
cat = cats[0]
filtrados = surtidos[cat["id"]][:8]
permitidas = {cat["id"], *hijos.get(cat["id"], [])}
check(f"filtrar por «{cat['nombre']}» solo devuelve esa rama",
      all(p.get("categoriaId") in permitidas for p in filtrados),
      str([(p["nombre"][:20], p.get("categoriaId")) for p in filtrados
           if p.get("categoriaId") not in permitidas]))

# El fallo que esto vigila: un filtro que no encaja con nada y, en vez de una
# rejilla vacía, vuelca el catálogo entero como si no hubiera filtro.
st, ninguna = a.get(f"/inventario/mostrador?bodegaId={bodega}&categoriaId=no-existe")
check("una categoría inexistente devuelve vacío, no todo el catálogo",
      st == 200 and ninguna == [], str(ninguna)[:80])

st, tope = a.get(f"/inventario/mostrador?limit=999&bodegaId={bodega}")
check("un limit desbocado se recorta", st == 200 and len(tope) <= 60, f"{len(tope)} productos")

print("\n5) El número que ve el cajero es el que aplica el kardex")
# Producto con saldo y sin trazabilidad (lote/serie complicarían la prueba).
candidato = None
st, todos = a.get(f"/inventario/productos/buscar?q=o&limit=40&bodegaId={bodega}")
for p in todos:
    if p.get("esServicio") or p.get("manejaLote") or p.get("manejaSerie"):
        continue
    if Decimal(p["stock"]) >= 2 and any(u["esBase"] for u in p.get("udms", [])):
        candidato = p
        break
if not candidato:
    raise SystemExit("no hay un producto simple con saldo ≥2 para probar")

hay = Decimal(candidato["stock"])
udm = next(u["udm"]["id"] for u in candidato["udms"] if u["esBase"])
print(f"  producto={candidato['nombre']} stock={hay}")

# Vender MÁS de lo que la búsqueda dijo: es justo lo que el POS ahora bloquea
# en pantalla, y el backend tiene que seguir rechazándolo.
st, r = a.post("/ventas", {
    "bodegaId": bodega, "turnoCajaId": tur,
    "lineas": [{"productoId": candidato["id"], "udmId": udm,
                "cantidad": float(hay + 1), "precioUnitario": 1000}],
    # Se paga de sobra a propósito: si el pago quedara corto la venta moriría
    # con 400 antes de llegar al kardex y el check daría un falso verde.
    "pagos": [{"metodo": "EFECTIVO", "monto": float((hay + 1) * 1000 * 2)}],
})
check("vender más de lo que dice la búsqueda → 409", st == 409, str(r)[:160])

# Y vender justo lo disponible sí pasa: el aviso no es más estricto que la regla.
#
# El pago va EXACTO, no el efectivo recibido: pagar de más deja la factura con
# pagos por encima del total y rompe uno de los invariantes de la base (fue un
# fallo real del POS viejo). El "cambio" se calcula en pantalla, no se factura.
TARIFA = {"GRAVADO_19": Decimal("0.19"), "GRAVADO_5": Decimal("0.05")}
tarifa = TARIFA.get(candidato.get("clasificacionIva") or "", Decimal(0))
subtotal = (hay * 1000).quantize(Decimal("0.01"))
esperado = (subtotal * (1 + tarifa)).quantize(Decimal("0.01"))

st, venta = a.post("/ventas", {
    "bodegaId": bodega, "turnoCajaId": tur,
    "lineas": [{"productoId": candidato["id"], "udmId": udm,
                "cantidad": float(hay), "precioUnitario": 1000}],
    "pagos": [{"metodo": "EFECTIVO", "monto": float(esperado)}],
})
check("vender exactamente lo disponible sí pasa", st == 201, str(venta)[:160])
check("y se cobra el total, no el efectivo recibido",
      Decimal(venta["total"]) == esperado, f"{venta.get('total')} vs {esperado}")

st, despues = a.get(f"/inventario/stock?bodegaId={bodega}&productoIds={candidato['id']}")
queda = Decimal(despues[0]["cantidad"]) if despues else Decimal(0)
check("tras la venta el stock que ve el POS queda en 0", queda == 0, str(queda))

st, r = a.get(f"/inventario/productos/buscar?q={candidato['sku']}&limit=3&bodegaId={bodega}")
check("y la búsqueda ya lo muestra sin existencias",
      any(p["id"] == candidato["id"] and Decimal(p["stock"]) == 0 for p in r))

# Devolver lo vendido para no dejar el catálogo de la demo en cero.
st, dev = a.get(f"/ventas/{venta['id']}")
linea = dev["lineas"][0]
st, r = a.post("/devoluciones", {
    "facturaId": venta["id"], "metodoReembolso": "EFECTIVO",
    "lineas": [{"facturaLineaId": linea["id"], "cantidad": float(hay)}],
})
check("se devuelve el stock usado por la prueba", st == 201, str(r)[:160])

a.post(f"/cajas/turnos/{tur}/cerrar", {"totalContado": 0})
raise SystemExit(resumen())
