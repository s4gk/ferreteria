#!/usr/bin/env python3
"""
Rellena los módulos que el mostrador toca a diario pero que las ventas por sí
solas no generan: **cotizaciones** y **traslados entre sedes**.

Por qué existe: en una ferretería la cotización es media jornada de trabajo —el
contratista pide lista de materiales, se le cotiza, vuelve a los tres días—, y
el traslado es lo que hace visible que hay cuatro bodegas y no una. Sin ellos, dos
pantallas del ERP abren vacías justo cuando se está enseñando el producto.

Todo por la API (`POST /cotizaciones` y `/inventario/traslados`), y solo la
FECHA se corrige por SQL, igual que en los otros generadores.

Cuidados:
  · Se traslada SOLO lo que la bodega origen tiene de sobra (deja un colchón):
    un traslado que deja a Yopal en ceros arruina la siguiente demostración.
  · Las cotizaciones van a nombre de clientes de empresa sobre todo: son los que
    piden lista de materiales. Y llevan varios renglones, que es lo que las hace
    parecer una obra y no un tiquete.

Uso:
    python3 scripts/demo/generar-gestion.py --cotizaciones 40 --traslados 12
    python3 scripts/demo/generar-gestion.py --cotizaciones 5 --simular
"""
import argparse
import os
import random
import sys
from datetime import date, timedelta
from decimal import Decimal

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "e2e"))
from api import Api  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def _cargar_generar_ventas():
    """`generar-ventas.py` tiene guion en el nombre: no se importa con `import`."""
    import importlib.util

    ruta = os.path.join(os.path.dirname(os.path.abspath(__file__)), "generar-ventas.py")
    spec = importlib.util.spec_from_file_location("generar_ventas", ruta)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


GV = _cargar_generar_ventas()

# Lo que nunca se traslada: dejar la bodega origen sin nada es peor que no mover.
COLCHON_TRASLADO = 10


def vendibles(api):
    st, productos = api.get("/inventario/productos")
    if st >= 400:
        raise SystemExit(f"No se pudo leer el catálogo: {productos}")
    aptos = []
    for p in productos:
        if not p.get("activo") or p.get("esServicio") or p.get("manejaLote") or p.get("manejaSerie"):
            continue
        if p.get("esKit"):
            continue
        base = next((u for u in p.get("udms", []) if u.get("esBase")), None)
        if not base or Decimal(str(p.get("precioVenta") or 0)) <= 0:
            continue
        aptos.append({"id": p["id"], "sku": p["sku"], "nombre": p["nombre"],
                      "udmId": base["udmId"]})
    return aptos


def cotizaciones(api, rng, cuantas, hoy, simular):
    st, clientes = api.get("/gestion/terceros?rol=cliente")
    clientes = [c for c in (clientes or []) if c.get("esCliente")]
    empresas = [c for c in clientes if c.get("tipoDocumento") == "NIT"] or clientes
    catalogo = vendibles(api)
    if not catalogo or not clientes:
        raise SystemExit("Faltan productos o clientes para cotizar")

    print(f"Cotizaciones: {cuantas}")
    if simular:
        return

    creadas = []
    for _ in range(cuantas):
        # La lista de materiales de una obra: entre 4 y 12 renglones.
        renglones = rng.sample(catalogo, rng.randint(4, 12))
        # Dos de cada tres las pide una empresa; el resto, un particular.
        cliente = rng.choice(empresas) if rng.random() < 0.66 else rng.choice(clientes)
        cuerpo = {
            "terceroId": cliente["id"],
            "diasValidez": rng.choice([8, 15, 15, 30]),
            "lineas": [{"productoId": p["id"], "udmId": p["udmId"],
                        "cantidad": float(rng.choice([2, 4, 5, 10, 12, 20, 25, 50]))}
                       for p in renglones],
        }
        st, cot = api.post("/cotizaciones", cuerpo)
        if st >= 400:
            print(f"  ⚠ {st}: {cot}")
            continue
        # Repartidas en los últimos 90 días: unas vigentes y otras ya vencidas,
        # que es lo que hace útil el filtro por estado.
        creadas.append((cot["id"], hoy - timedelta(days=rng.randint(0, 90))))

    if not creadas:
        print("  no se creó ninguna cotización")
        return

    valores = ",".join(
        f"('{cid}', timestamp '{cuando} {8 + (i % 9):02d}:{(i * 7) % 60:02d}:00')"
        for i, (cid, cuando) in enumerate(creadas)
    )
    GV.psql(f"""
BEGIN;
CREATE TEMP TABLE nuevo_cot(id text PRIMARY KEY, ts timestamp) ON COMMIT DROP;
INSERT INTO nuevo_cot VALUES {valores};
UPDATE cotizacion c
   SET creado_en = n.ts,
       valida_hasta = n.ts + (c.valida_hasta - c.creado_en)
  FROM nuevo_cot n WHERE c.id = n.id;
COMMIT;
""")
    print(f"  ✔ {len(creadas)} cotizaciones creadas y fechadas")


def traslados(api, rng, cuantos, hoy, simular):
    # La UDM base no viene en /existencias: se toma del catálogo.
    udm_de = {p["id"]: p["udmId"] for p in vendibles(api)}
    st, bodegas = api.get("/inventario/bodegas")
    bodegas = [b for b in (bodegas or []) if b.get("activa", True)]
    if len(bodegas) < 2:
        raise SystemExit("Hacen falta al menos dos bodegas")

    print(f"Traslados: {cuantos}")
    if simular:
        return

    # Yopal es la bodega grande: casi siempre es la que surte a las demás.
    principal = next((b for b in bodegas if b["codigo"] == "YOP"), bodegas[0])
    destinos = [b for b in bodegas if b["id"] != principal["id"]]

    creados = []
    for _ in range(cuantos):
        destino = rng.choice(destinos)
        st, existencias = api.get(f"/inventario/existencias?bodegaId={principal['id']}")
        if st >= 400:
            print(f"  ⚠ no se pudieron leer existencias: {existencias}")
            return
        disponibles = [e for e in existencias
                       if float(e.get("cantidad") or 0) > COLCHON_TRASLADO * 3
                       and e["productoId"] in udm_de]
        if not disponibles:
            print("  no hay existencias con holgura para trasladar")
            return

        elegidos = rng.sample(disponibles, min(rng.randint(2, 5), len(disponibles)))
        lineas = []
        for e in elegidos:
            libre = int(float(e["cantidad"])) - COLCHON_TRASLADO
            if libre < 2:
                continue
            lineas.append({
                "productoId": e["productoId"],
                "udmId": udm_de[e["productoId"]],
                "cantidad": float(rng.randint(2, max(2, min(libre, 30)))),
            })
        if not lineas:
            continue

        st, tr = api.post("/inventario/traslados", {
            "bodegaOrigenId": principal["id"],
            "bodegaDestinoId": destino["id"],
            "nota": f"Reposición de mostrador · {destino['nombre']}",
            "lineas": lineas,
        })
        if st >= 400:
            print(f"  ⚠ {st}: {tr}")
            continue
        creados.append((tr["id"], hoy - timedelta(days=rng.randint(1, 120))))

    if not creados:
        print("  no se creó ningún traslado")
        return

    valores = ",".join(
        f"('{tid}', timestamp '{cuando} {7 + (i % 8):02d}:{(i * 11) % 60:02d}:00')"
        for i, (tid, cuando) in enumerate(creados)
    )
    GV.psql(f"""
BEGIN;
CREATE TEMP TABLE nuevo_tr(id text PRIMARY KEY, ts timestamp) ON COMMIT DROP;
INSERT INTO nuevo_tr VALUES {valores};
CREATE TEMP TABLE ajuste_tr ON COMMIT DROP AS
  SELECT n.id, n.ts - t.creado_en AS delta
    FROM nuevo_tr n JOIN traslado t ON t.id = n.id;
UPDATE movimiento_inventario m SET creado_en = m.creado_en + a.delta
  FROM ajuste_tr a WHERE m.ref_tipo = 'TRASLADO' AND m.ref_id = a.id;
UPDATE traslado t SET creado_en = t.creado_en + a.delta
  FROM ajuste_tr a WHERE t.id = a.id;
COMMIT;
""")
    print(f"  ✔ {len(creados)} traslados creados y fechados")


def main():
    ap = argparse.ArgumentParser(description="Cotizaciones y traslados de demostración")
    ap.add_argument("--cotizaciones", type=int, default=40)
    ap.add_argument("--traslados", type=int, default=12)
    ap.add_argument("--semilla", type=int, default=20260819)
    ap.add_argument("--simular", action="store_true")
    args = ap.parse_args()

    rng = random.Random(args.semilla)
    api = Api()
    hoy = date.today()

    if args.cotizaciones:
        cotizaciones(api, rng, args.cotizaciones, hoy, args.simular)
    if args.traslados:
        traslados(api, rng, args.traslados, hoy, args.simular)


if __name__ == "__main__":
    main()
