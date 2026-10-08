#!/usr/bin/env python3
"""
Recorre un rango de fechas y arma el historial completo de la demo: ventas todos
los días que la ferretería abre, y entradas de mercancía cada cierto tiempo para
que el inventario no se agote a mitad del periodo.

Por qué existe: `generar-ventas.py` hace UN día. Llamarlo a mano 180 veces es
donde se cuela el error —días saltados, sábados iguales a martes, o el stock
agotado en abril y tres meses de "sin existencias" detrás—. Aquí vive el
calendario y allí la mecánica de vender.

Qué hace creíble la curva:
  · **Domingo cerrado.** Una ferretería de pueblo no abre; un domingo con ventas
    es lo primero que delata datos inventados.
  · **El sábado es el día fuerte** (casi el doble que un martes): es cuando el
    maestro de obra y el particular hacen la compra de la semana.
  · **Tendencia de crecimiento suave** mes a mes, para que el comparativo del
    panel tenga algo que comparar y no salga plano.
  · **Reabastecimiento rotando por bodega** cada dos semanas: sin esto el stock
    cae en línea recta y la demo termina con el catálogo en ceros.

Uso:
    python3 scripts/demo/generar-historial.py --desde 2026-02-19 --hasta 2026-08-19
    python3 scripts/demo/generar-historial.py --desde 2026-02-19 --hasta 2026-08-19 --simular
"""
import argparse
import os
import random
import subprocess
import sys
from datetime import date, datetime, timedelta

AQUI = os.path.dirname(os.path.abspath(__file__))
BODEGAS = ["YOP", "VIL", "MON", "AGZ"]

# Ventas base por día de la semana (lunes=0 … domingo=6). El domingo no abre.
BASE_SEMANA = {0: 15, 1: 14, 2: 15, 3: 16, 4: 20, 5: 30, 6: 0}


def dia(texto):
    if texto in ("hoy", "today"):
        return date.today()
    return datetime.strptime(texto, "%Y-%m-%d").date()


def correr(script, *argumentos):
    r = subprocess.run(
        [sys.executable, os.path.join(AQUI, script), *map(str, argumentos)],
        capture_output=True, text=True,
    )
    if r.returncode != 0:
        return False, (r.stderr or r.stdout)[-400:]
    return True, r.stdout.strip().splitlines()[-1] if r.stdout.strip() else ""


def main():
    ap = argparse.ArgumentParser(description="Genera el historial completo de la demo")
    ap.add_argument("--desde", required=True)
    ap.add_argument("--hasta", required=True)
    ap.add_argument("--cada", type=int, default=14,
                    help="Cada cuántos días entra mercancía a una bodega")
    ap.add_argument("--crecimiento", type=float, default=0.02,
                    help="Crecimiento mensual compuesto de las ventas")
    ap.add_argument("--semilla", type=int, default=20260819)
    ap.add_argument("--simular", action="store_true")
    args = ap.parse_args()

    inicio, fin = dia(args.desde), dia(args.hasta)
    if fin < inicio:
        raise SystemExit("--hasta es anterior a --desde")

    rng = random.Random(args.semilla)
    total_ventas = 0
    dias_abiertos = 0
    compras = 0
    fallos = []

    actual = inicio
    indice = 0
    while actual <= fin:
        # Mercancía que entra: rota la bodega para que ninguna quede rezagada.
        if indice % args.cada == 0:
            bodega = BODEGAS[(indice // args.cada) % len(BODEGAS)]
            cuantos = 70 if bodega == "YOP" else 45
            compras += 1
            if not args.simular:
                ok, salida = correr("generar-compras.py", "--bodega", bodega,
                                    "--dia", actual, "--productos", cuantos,
                                    "--por-orden", 30)
                if not ok:
                    fallos.append((actual, "compras " + bodega, salida))
                    compras -= 1

        base = BASE_SEMANA[actual.weekday()]
        if base:
            dias_abiertos += 1
            meses = (actual - inicio).days / 30.0
            factor = (1 + args.crecimiento) ** meses
            # ±25 % de ruido: dos martes seguidos nunca venden lo mismo.
            cuantas = max(3, int(round(base * factor * rng.uniform(0.75, 1.25))))
            total_ventas += cuantas
            if not args.simular:
                ok, salida = correr("generar-ventas.py", "--dia", actual, "--ventas", cuantas)
                if not ok:
                    fallos.append((actual, "ventas", salida))
                else:
                    print(f"{actual} ({'LMXJVSD'[actual.weekday()]}) · {cuantas:>3} ventas")
            else:
                print(f"{actual} ({'LMXJVSD'[actual.weekday()]}) · {cuantas:>3} ventas")

        actual += timedelta(days=1)
        indice += 1

    print()
    print(f"{'Simulación: ' if args.simular else ''}{dias_abiertos} días abiertos · "
          f"~{total_ventas} ventas · {compras} entradas de mercancía")
    for cuando, que, detalle in fallos:
        print(f"  ✘ {cuando} {que}: {detalle}")


if __name__ == "__main__":
    main()
