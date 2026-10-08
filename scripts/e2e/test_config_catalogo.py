"""
E2E: datos de la empresa, cargue masivo del catálogo y ajuste masivo de precios.

Son las tres piezas que hacen instalable el sistema en un cliente nuevo. Lo que
se vigila aquí:

  - La configuración de empresa NO puede filtrar las claves del proveedor DIAN
    ni del adaptador contable, que viven en la misma tabla.
  - Reimportar el mismo archivo NO puede duplicar existencias. Es el error más
    caro de un cargue masivo y la razón de que el stock inicial solo aplique a
    productos nuevos.
  - Un ajuste de precios sin confirmar NO puede tocar nada.
"""
import time
from decimal import Decimal

from api import Api, check, resumen

a = Api()
# SKU distinto en cada corrida: la prueba tiene que ejercitar SIEMPRE el camino
# de "producto nuevo" (stock inicial, categoría creada), y con un SKU fijo la
# segunda corrida caería por el de actualización y daría un falso rojo.
SUF = f"E2E-CAT-{int(time.time()) % 1000000}"

print("1) Datos de la empresa")
st, antes = a.get("/configuracion/empresa")
check("se pueden leer los datos de la empresa", st == 200 and antes, str(antes)[:120])
check("NO se exponen las claves cifradas de la tabla",
      not any("Enc" in k or "ApiKey" in k for k in (antes or {}).keys()), str(list((antes or {}).keys())))

st, r = a.patch("/configuracion/empresa", {"nit": "no-es-un-nit!"})
check("rechaza un NIT con basura", st == 400, str(r)[:120])

st, r = a.patch("/configuracion/empresa", {"telefono": "(608) 634 5678"})
check("guarda un cambio válido", st == 200, str(r)[:120])
# Se deja como estaba para no ensuciar la demo.
a.patch("/configuracion/empresa", {k: antes[k] or "" for k in
                                   ("razonSocial", "nit", "dv", "direccion", "telefono", "email")})

m = Api(email="maria@ferreteria.local", password="maria1234")
check("la cajera no ve ni toca la configuración",
      m.get("/configuracion/empresa")[0] == 403 and m.patch("/configuracion/empresa", {"nit": "1"})[0] == 403)

print("\n2) Cargue masivo: la previa no toca nada")
filas_malas = [
    {"sku": f"{SUF}-1", "nombre": "Producto bueno", "udm": "UND", "precioVenta": 1000, "stockInicial": 10, "bodega": "YOP"},
    {"sku": f"{SUF}-1", "nombre": "Repetido"},
    {"sku": f"{SUF}-2"},
    {"sku": f"{SUF}-3", "nombre": "Unidad inventada", "udm": "BULTO"},
    {"sku": f"{SUF}-4", "nombre": "Stock sin bodega", "udm": "UND", "stockInicial": 5},
]
st, previa = a.post("/inventario/productos/importar", {"filas": filas_malas})
check("la previa responde sin aplicar", st == 201 and previa["aplicado"] is False, str(previa)[:120])
motivos = {f["fila"]: (f["motivo"] or "") for f in previa["filas"] if f["accion"] == "error"}
check("detecta el SKU repetido dentro del archivo", "repetido" in motivos.get(2, "").lower(), motivos.get(2))
check("exige nombre en un producto nuevo", "nombre" in motivos.get(3, "").lower(), motivos.get(3))
check("rechaza una unidad que no existe", "BULTO" in motivos.get(4, ""), motivos.get(4))
check("exige bodega cuando hay stock inicial", "bodega" in motivos.get(5, "").lower(), motivos.get(5))
st, r = a.get(f"/inventario/productos/buscar?q={SUF}-1")
check("la previa NO creó nada", r == [], str(r)[:100])

print("\n3) Cargue masivo: aplicar e idempotencia")
buenas = [
    {"sku": f"{SUF}-1", "nombre": "Tubo de prueba", "categoria": f"Categoría {SUF}", "udm": "UND",
     "precioVenta": 1000, "costo": 600, "stockInicial": 10, "bodega": "YOP", "stockMinimo": 3, "iva": "GRAVADO_19"},
]
st, r1 = a.post("/inventario/productos/importar", {"filas": buenas, "confirmar": True})
check("crea el producto", st == 201 and r1["resumen"]["creados"] == 1, str(r1["resumen"]))

_, bodegas = a.get("/inventario/bodegas")
yop = next(b["id"] for b in bodegas if b["codigo"] == "YOP")
_, hallado = a.get(f"/inventario/productos/buscar?q={SUF}-1&bodegaId={yop}")
pid = hallado[0]["id"]
check("queda con el stock inicial del archivo", Decimal(hallado[0]["stock"]) == 10, hallado[0]["stock"])

# El mismo archivo otra vez: es lo que hace cualquiera tras corregir una fila.
st, r2 = a.post("/inventario/productos/importar", {"filas": buenas, "confirmar": True})
check("reimportar actualiza en vez de duplicar", r2["resumen"]["actualizados"] == 1 and r2["resumen"]["creados"] == 0,
      str(r2["resumen"]))
_, stock2 = a.get(f"/inventario/stock?bodegaId={yop}&productoIds={pid}")
check("el stock NO se duplicó al reimportar", Decimal(stock2[0]["cantidad"]) == 10, str(stock2))
check("y avisa por qué ignoró el stock",
      any("stock" in av.lower() for av in r2["filas"][0]["avisos"]), str(r2["filas"][0]["avisos"]))

# Un cambio de precio en el archivo sí se aplica al reimportar.
buenas[0]["precioVenta"] = 1500
a.post("/inventario/productos/importar", {"filas": buenas, "confirmar": True})
_, tras = a.get(f"/inventario/productos/buscar?q={SUF}-1")
check("reimportar sí actualiza el precio", Decimal(tras[0]["precioVenta"]) == 1500, tras[0]["precioVenta"])

print("\n4) Ajuste masivo de precios")
st, previa = a.post("/inventario/precios/ajuste-masivo",
                    {"modo": "porcentaje", "valor": 10, "texto": SUF, "redondearA": 0})
check("la previa dice qué cambiaría", st == 201 and previa["aplicado"] is False, str(previa["resumen"]))
cambio = next(c for c in previa["cambios"] if c["sku"] == f"{SUF}-1")
check("calcula bien el precio nuevo (+10%)", Decimal(cambio["precioNuevo"]) == 1650, cambio["precioNuevo"])
_, sin_tocar = a.get(f"/inventario/productos/buscar?q={SUF}-1")
check("la previa NO cambió el precio real", Decimal(sin_tocar[0]["precioVenta"]) == 1500, sin_tocar[0]["precioVenta"])

st, ap = a.post("/inventario/precios/ajuste-masivo",
                {"modo": "porcentaje", "valor": 10, "texto": SUF, "redondearA": 100, "confirmar": True})
check("aplica el ajuste", st == 201 and ap["aplicado"] is True, str(ap["resumen"]))
_, ahora = a.get(f"/inventario/productos/buscar?q={SUF}-1")
# 1500 × 1,10 = 1.650 → redondeado al múltiplo de 100 más cercano = 1.700
check("respeta el redondeo pedido", Decimal(ahora[0]["precioVenta"]) == 1700, ahora[0]["precioVenta"])

st, mg = a.post("/inventario/precios/ajuste-masivo",
                {"modo": "margen", "valor": 50, "texto": SUF, "confirmar": True})
_, conMargen = a.get(f"/inventario/productos/buscar?q={SUF}-1")
# costo 600 × 1,50 = 900
check("el modo margen recalcula desde el costo", Decimal(conMargen[0]["precioVenta"]) == 900,
      conMargen[0]["precioVenta"])

print("\n5) Quién puede hacer qué")
check("la cajera no puede importar catálogo",
      m.post("/inventario/productos/importar", {"filas": buenas})[0] == 403)
check("la cajera no puede reajustar precios",
      m.post("/inventario/precios/ajuste-masivo", {"modo": "porcentaje", "valor": 1})[0] == 403)

# Se descontinúa lo que creó la prueba: no se puede borrar (tiene kardex), pero
# desactivado sale del catálogo y del POS y no ensucia la demo.
a.patch(f"/inventario/productos/{pid}", {"activo": False})

raise SystemExit(resumen())
