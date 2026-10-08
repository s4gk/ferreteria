"""Smoke autenticado del frontend: que las páginas rendericen 200 y el proxy funcione."""
import json, urllib.request, urllib.error, http.cookiejar

WEB = "http://127.0.0.1:4101"  # Next escucha aquí; socat TLS expone 4100

jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

# Login por el proxy same-origin del front
req = urllib.request.Request(
    WEB + "/api/auth/login",
    data=json.dumps({"email": "admin@ferreteria.local", "password": "admin1234"}).encode(),
    headers={"content-type": "application/json"}, method="POST")
with op.open(req) as r:
    tok = json.loads(r.read().decode())["accessToken"]
print("login vía proxy del front: OK")

# El middleware edge lee la cookie
jar.set_cookie(http.cookiejar.Cookie(
    0, "ferreteria_token", tok, None, False, "127.0.0.1", False, False,
    "/", True, False, None, False, None, None, {}))

RUTAS = [
    "/", "/pos",
    "/clientes/cartera", "/clientes/recibos", "/clientes",
    "/cajas", "/cajas/sangrias", "/cajas/arqueo", "/configuracion", "/configuracion/cajas",
    "/ventas/facturas", "/ventas/devoluciones",
    "/facturacion", "/facturacion/contingencia",
    "/reportes", "/reportes/margen", "/reportes/cartera",
    "/inventario", "/inventario/lotes", "/compras/ordenes",
    "/servicios", "/servicios/rma", "/finanzas/conciliacion",
]

fallos = 0
for ruta in RUTAS:
    try:
        with op.open(urllib.request.Request(WEB + ruta)) as r:
            cuerpo = r.read().decode(errors="ignore")
            estado = r.status
    except urllib.error.HTTPError as e:
        estado, cuerpo = e.code, ""
    marca = "✔" if estado == 200 else "✘"
    if estado != 200:
        fallos += 1
    extra = ""
    if estado == 200 and "Datos de muestra" in cuerpo:
        extra = "  (⚠ sigue mostrando datos de muestra)"
    print(f"  {marca} [{estado}] {ruta}{extra}")

print(f"\nfallos: {fallos}")
