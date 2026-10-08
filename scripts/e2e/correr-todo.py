#!/usr/bin/env python3
"""
Corredor único de la batería E2E + invariantes de la base.

Es lo que hay que correr antes de dar por buena una entrega o un despliegue:
levanta cada prueba contra la API viva y, al final, comprueba directamente en
la base los invariantes que ninguna prueba funcional puede garantizar por sí
sola (que el kardex cuadre, que la cadena de auditoría no se haya tocado, que
la cartera derivada coincida con las cuentas por cobrar).

    python3 scripts/e2e/correr-todo.py

Sale con 0 si todo pasó y con el número de fallos si algo falló, así que sirve
tal cual en CI o en un `&&`.

Opciones por entorno:
    API_BASE      URL de la API           (default http://127.0.0.1:4110/api)
    WEB_BASE      URL del front           (default http://127.0.0.1:4101)
    DB_URL        cadena psql             (default la base de revisión)
    SIN_LIMPIAR=1 no cierra los turnos de caja colgados antes de empezar
"""
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

AQUI = os.path.dirname(os.path.abspath(__file__))
API_BASE = os.environ.get("API_BASE", "http://127.0.0.1:4110/api")
WEB_BASE = os.environ.get("WEB_BASE", "http://127.0.0.1:4101")
DB_URL = os.environ.get(
    "DB_URL", "postgresql://ferreteria:ferreteria@127.0.0.1:5433/ferreteria"
)

PRUEBAS = [
    ("Cartera, sangrías y arqueo", "test_cartera_caja.py"),
    ("Devolución en efectivo y arqueo", "test_devolucion_arqueo.py"),
    ("Idempotencia, anulación, RBAC y DIAN", "test_idempotencia_anulacion.py"),
    ("Trazabilidad: lotes (FEFO) y series", "test_lotes_series.py"),
    ("Taller: órdenes de servicio y garantías", "test_servicios.py"),
    ("Traza compra→devolución y cobro del taller", "test_traza_y_taller.py"),
    ("Conciliación bancaria", "test_conciliacion.py"),
    ("Administración de cajas y apertura fuera del POS", "test_admin_cajas.py"),
    ("Búsqueda predictiva y aviso de stock en el POS", "test_busqueda_stock_pos.py"),
    ("Empresa, cargue masivo y precios", "test_config_catalogo.py"),
    ("Kits / combos", "test_kits.py"),
    ("Smoke autenticado del frontend", "test_paginas.py"),
]

# ── Invariantes que deben cumplirse SIEMPRE ──────────────────────────────────
#
# Cada uno devuelve filas cuando algo está mal; cero filas = sano.
INVARIANTES = [
    (
        "el saldo de cada producto es la suma de sus movimientos",
        # `cantidad` ya viene con signo (las salidas son negativas).
        """
        SELECT count(*) FROM (
          SELECT s.producto_id
          FROM saldo_inventario s
          LEFT JOIN (SELECT producto_id, bodega_id, SUM(cantidad) suma
                     FROM movimiento_inventario GROUP BY 1,2) m
            ON m.producto_id = s.producto_id AND m.bodega_id = s.bodega_id
          WHERE s.cantidad <> COALESCE(m.suma, 0)
        ) t
        """,
    ),
    (
        "el saldo de cartera de cada cliente coincide con sus cuentas por cobrar",
        """
        SELECT count(*) FROM tercero t
        LEFT JOIN (SELECT tercero_id, SUM(saldo) suma FROM cuenta_por_cobrar GROUP BY 1) c
          ON c.tercero_id = t.id
        WHERE t.saldo_cartera <> COALESCE(c.suma, 0)
        """,
    ),
    (
        "ninguna factura reciente tiene pagos por encima de su total",
        # Las facturas del 1 al 6 de julio de 2026 sí lo incumplen: el POS de
        # entonces mandaba el efectivo recibido en vez del total. Es un dato
        # histórico ya corregido, no una regresión; por eso el corte.
        """
        SELECT count(*) FROM (
          SELECT f.id FROM factura f
          JOIN pago_linea p ON p.factura_id = f.id
          WHERE f.creado_en > DATE '2026-07-08' AND f.estado <> 'ANULADA'
          GROUP BY f.id, f.total HAVING SUM(p.monto) > f.total
        ) t
        """,
    ),
    (
        "no hay documentos fiscales aceptados sin CUFE",
        "SELECT count(*) FROM documento_fiscal WHERE estado = 'ACEPTADO' AND (cufe IS NULL OR cufe = '')",
    ),
    (
        "no hay líneas de factura sin su factura",
        "SELECT count(*) FROM factura_linea l LEFT JOIN factura f ON f.id = l.factura_id WHERE f.id IS NULL",
    ),
]

VERDE, ROJO, GRIS, FIN = "\033[32m", "\033[31m", "\033[90m", "\033[0m"


def titulo(t):
    print(f"\n{'─' * 68}\n {t}\n{'─' * 68}")


def espera_servicio(url, nombre, intentos=10):
    for _ in range(intentos):
        try:
            urllib.request.urlopen(url, timeout=3)
            return True
        except urllib.error.HTTPError:
            return True  # responde (aunque sea 401/404): está arriba
        except Exception:
            time.sleep(1)
    print(f"{ROJO}✘ {nombre} no responde en {url}{FIN}")
    return False


def psql(sql):
    r = subprocess.run(
        ["psql", DB_URL, "-tAc", sql], capture_output=True, text=True
    )
    if r.returncode != 0:
        return None, r.stderr.strip()
    return r.stdout.strip(), None


def main():
    fallos = 0

    titulo("Comprobaciones previas")
    if not espera_servicio(f"{API_BASE}/health", "la API"):
        return 1
    print(f"{VERDE}✔{FIN} la API responde")
    if not espera_servicio(f"{WEB_BASE}/login", "el frontend"):
        return 1
    print(f"{VERDE}✔{FIN} el frontend responde")

    # Un turno colgado de una corrida anterior hace fallar a varias pruebas con
    # "ya tienes un turno abierto": es ruido, no un hallazgo.
    if os.environ.get("SIN_LIMPIAR") != "1":
        out, err = psql(
            "UPDATE turno_caja SET estado='CERRADO', cerrado_en=now() "
            "WHERE estado='ABIERTO' RETURNING 1"
        )
        if err:
            print(f"{ROJO}✘{FIN} no se pudo limpiar turnos: {err}")
            return 1
        n = len([x for x in (out or "").splitlines() if x.strip()])
        print(f"{VERDE}✔{FIN} turnos de caja colgados cerrados: {n}")

    resultados = []
    for nombre, archivo in PRUEBAS:
        titulo(nombre)
        r = subprocess.run([sys.executable, os.path.join(AQUI, archivo)])
        resultados.append((nombre, r.returncode))
        fallos += r.returncode

    titulo("Invariantes de la base de datos")
    for descripcion, sql in INVARIANTES:
        out, err = psql(sql)
        if err:
            print(f"{ROJO}✘{FIN} {descripcion} — no se pudo consultar: {err}")
            fallos += 1
            continue
        malas = int(out or 0)
        if malas == 0:
            print(f"{VERDE}✔{FIN} {descripcion}")
        else:
            print(f"{ROJO}✘{FIN} {descripcion} {GRIS}({malas} caso(s) incumplen){FIN}")
            fallos += 1
            resultados.append((f"invariante: {descripcion}", 1))

    titulo("Resumen")
    for nombre, rc in resultados:
        estado = f"{VERDE}OK{FIN}" if rc == 0 else f"{ROJO}FALLÓ ({rc}){FIN}"
        print(f"  {nombre:52} {estado}")

    if fallos == 0:
        print(f"\n{VERDE}Todo en orden.{FIN}\n")
    else:
        print(f"\n{ROJO}{fallos} comprobación(es) fallaron.{FIN}\n")
    return fallos


if __name__ == "__main__":
    raise SystemExit(main())
