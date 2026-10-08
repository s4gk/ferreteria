#!/usr/bin/env python3
"""
Prueba de carga del POS.

Responde dos preguntas que las pruebas funcionales no pueden:

  1. ¿El buscador en vivo del POS agota el límite de peticiones? Cada tecla que
     escribe la cajera es una consulta; con varias cajas a la vez se acumulan.
  2. ¿El kardex aguanta ventas concurrentes sobre el MISMO producto sin
     descuadrarse? El bloqueo optimista puede reintentar, pero el invariante
     `saldo == suma de movimientos` no puede romperse jamás.

    python3 scripts/e2e/carga_pos.py [--busquedas 300] [--ventas 30]

Sale con 0 si todo se sostuvo, o con el número de problemas.
"""
import argparse
import os
import subprocess
import sys
import threading
import time
import uuid
from decimal import Decimal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from api import Api, check, resumen  # noqa: E402

DB_URL = os.environ.get(
    "DB_URL", "postgresql://ferreteria:ferreteria@127.0.0.1:5433/ferreteria"
)


def psql(sql):
    r = subprocess.run(["psql", DB_URL, "-tAc", sql], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--busquedas", type=int, default=300)
    ap.add_argument("--ventas", type=int, default=30)
    ap.add_argument("--hilos", type=int, default=8)
    args = ap.parse_args()

    a = Api()

    # ── 1. Ráfaga de búsquedas (simula varias cajeras tecleando) ─────────────
    print(f"\n1) {args.busquedas} búsquedas en vivo con {args.hilos} cajas simultáneas")
    codigos = [0, 0]  # [ok, rate-limited]
    latencias = []
    lock = threading.Lock()
    terminos = ["tor", "cem", "cab", "tub", "mar", "pin", "sil", "lla"]

    def buscar(i):
        t0 = time.monotonic()
        st, _ = a.get(f"/inventario/productos/buscar?q={terminos[i % len(terminos)]}")
        dt = (time.monotonic() - t0) * 1000
        with lock:
            latencias.append(dt)
            if st == 200:
                codigos[0] += 1
            elif st == 429:
                codigos[1] += 1

    hilos = []
    t0 = time.monotonic()
    for i in range(args.busquedas):
        h = threading.Thread(target=buscar, args=(i,))
        hilos.append(h)
        h.start()
        while sum(1 for x in hilos if x.is_alive()) >= args.hilos:
            time.sleep(0.002)
    for h in hilos:
        h.join()
    total_s = time.monotonic() - t0

    latencias.sort()
    p50 = latencias[len(latencias) // 2]
    p95 = latencias[int(len(latencias) * 0.95)]
    print(f"    {args.busquedas} búsquedas en {total_s:.1f}s "
          f"({args.busquedas / total_s:.0f}/s) · p50 {p50:.0f} ms · p95 {p95:.0f} ms")
    check("ninguna búsqueda fue rechazada por el límite de peticiones",
          codigos[1] == 0, f"{codigos[1]} respuestas 429")
    check("todas las búsquedas respondieron 200", codigos[0] == args.busquedas,
          f"{codigos[0]}/{args.busquedas}")
    check("la búsqueda responde por debajo de 1 s en el p95", p95 < 1000, f"p95={p95:.0f} ms")

    # ── 2. Ventas concurrentes sobre el MISMO producto ───────────────────────
    print(f"\n2) {args.ventas} ventas simultáneas del mismo producto")
    # La venta se ancla al turno, y el turno a la bodega de su caja: hay que
    # elegir la caja cuya bodega tenga stock suficiente, no la primera libre.
    _, cajas = a.get("/cajas")
    libres = [c for c in cajas if not c["turnoAbierto"]]
    if not libres:
        print("    no hay ninguna caja libre; cierra los turnos abiertos primero")
        return resumen()

    elegida = None
    for c in libres:
        bod = c["bodega"]["id"]
        _, ex = a.get(f"/inventario/existencias?bodegaId={bod}")
        cand = next((p for p in ex if Decimal(str(p["cantidad"])) >= args.ventas), None)
        if cand:
            elegida, disp = c, cand
            break
    if elegida is None:
        print(f"    ninguna caja libre tiene una bodega con {args.ventas} unidades "
              f"de un mismo producto")
        return resumen()

    st, turno = a.post("/cajas/turnos/abrir", {"cajaId": elegida["id"]})
    if st != 201:
        print(f"    no se pudo abrir turno: {turno}")
        return resumen()
    tur, bodega = turno["id"], turno["caja"]["bodega"]["id"]
    pid = disp["productoId"]
    udm = next(u["udmId"] for u in disp["producto"]["udms"] if u["esBase"])
    stock0 = Decimal(str(disp["cantidad"]))
    print(f"    producto={disp['producto']['nombre']} stock inicial={stock0}")

    res = {"ok": 0, "conflicto": 0, "otro": 0}
    fallos = {}  # código HTTP → (cuántos, ejemplo del mensaje)
    def vender(_i):
        st, r = a.post("/ventas", {
            "bodegaId": bodega, "turnoCajaId": tur,
            "lineas": [{"productoId": pid, "udmId": udm, "cantidad": 1, "precioUnitario": 1000}],
            "pagos": [{"metodo": "EFECTIVO", "monto": 1190}],
        }, headers={"Idempotency-Key": str(uuid.uuid4())})
        with lock:
            if st == 201:
                res["ok"] += 1
            elif st == 409:
                res["conflicto"] += 1
            else:
                res["otro"] += 1
                n, ej = fallos.get(st, (0, r))
                fallos[st] = (n + 1, ej)

    hs = [threading.Thread(target=vender, args=(i,)) for i in range(args.ventas)]
    t0 = time.monotonic()
    for h in hs:
        h.start()
    for h in hs:
        h.join()
    dt = time.monotonic() - t0
    print(f"    {args.ventas} ventas en {dt:.1f}s ({args.ventas / dt:.1f}/s) → "
          f"ok={res['ok']} conflictos={res['conflicto']} otros={res['otro']}")

    for st_, (n, ej) in sorted(fallos.items()):
        msg = ej.get("message") if isinstance(ej, dict) else str(ej)[:120]
        print(f"    ✘ {n} venta(s) fallaron con HTTP {st_}: {msg}")
    check("todas las ventas concurrentes se registraron", res["ok"] == args.ventas,
          f"ok={res['ok']} conflictos={res['conflicto']} otros={res['otro']}")

    stock1 = psql(f"SELECT cantidad FROM saldo_inventario WHERE producto_id='{pid}' "
                  f"AND bodega_id='{bodega}'")
    check("el stock bajó exactamente lo vendido",
          stock1 is not None and Decimal(stock1) == stock0 - res["ok"],
          f"{stock0} → {stock1} (vendidas {res['ok']})")

    # El invariante que no puede romperse pase lo que pase.
    descuadres = psql(f"""
      SELECT count(*) FROM (
        SELECT s.producto_id FROM saldo_inventario s
        LEFT JOIN (SELECT producto_id, bodega_id, SUM(cantidad) suma
                   FROM movimiento_inventario GROUP BY 1,2) m
          ON m.producto_id = s.producto_id AND m.bodega_id = s.bodega_id
        WHERE s.cantidad <> COALESCE(m.suma, 0)
      ) t""")
    check("el kardex sigue cuadrando tras la concurrencia", descuadres == "0",
          f"{descuadres} descuadre(s)")

    a.post(f"/cajas/turnos/{tur}/cerrar",
           {"totalContado": float(Decimal(turno["fondoInicial"]) + 1190 * res["ok"])})
    return resumen()


if __name__ == "__main__":
    raise SystemExit(main())
