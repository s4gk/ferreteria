#!/usr/bin/env python3
"""
Surte una bodega con órdenes de compra REALES: crea la orden, la recibe y deja
el kardex, el costo promedio y la cuenta por pagar como los dejaría el almacén
un día de entrega.

Por qué existe: `cargar-catalogo.py` solo puede poner existencias al CREAR el
producto, y siempre en una bodega (por diseño: reimportar no puede duplicar
stock). Las demás sedes quedaban vacías y el historial de ventas caía entero en
Villanueva, que es justo lo contrario de lo que hay que enseñar en un ERP
multi-bodega. Además, una demo donde el inventario nunca ENTRA no tiene kardex
que mostrar: solo salidas.

Todo pasa por la API (`POST /compras/ordenes` y `/ordenes/:id/recibir`). Lo
único que se toca por SQL es la FECHA, igual que en `generar-ventas.py`: la API
estampa "ahora" y aquí hacen falta entregas repartidas en el tiempo.

Cuidados:
  · Se saltan los productos con lote, con serie y los de servicio: piden
    trazabilidad y no aportan al escaparate.
  · El costo de compra oscila ±6 % sobre el costo promedio del producto. Así el
    costo promedio ponderado se MUEVE con cada entrada —que es lo que hace
    interesante el informe de márgenes— sin dispararse.
  · Una de cada tres entregas se deja a crédito (`generarCxP`), para que el
    módulo de cuentas por pagar tenga vencimientos escalonados y no salga vacío.

Uso:
    python3 scripts/demo/generar-compras.py --bodega VIL --dia 2026-02-17 --productos 120
    python3 scripts/demo/generar-compras.py --bodega YOP --dia 2026-05-04 --productos 40 --simular
"""
import argparse
import os
import random
import sys
from decimal import Decimal

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "e2e"))
from api import Api  # noqa: E402

# Se reutiliza el retrofechado y la conexión de `generar-ventas.py`: es el mismo
# problema resuelto una vez.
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


def productos_aptos(api):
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
        if not base:
            continue
        costo = Decimal(str(p.get("costoPromedio") or 0))
        if costo <= 0:
            continue
        aptos.append({
            "id": p["id"], "sku": p["sku"], "nombre": p["nombre"],
            "udmId": base["udmId"], "costo": costo,
        })
    return aptos


def cantidad_para(rng, costo: Decimal) -> int:
    """Se compra por bulto lo barato y por unidades lo caro."""
    c = int(costo)
    if c < 1_000:
        return rng.choice([200, 300, 400, 500, 600])
    if c < 10_000:
        return rng.choice([40, 60, 80, 100, 120])
    if c < 50_000:
        return rng.choice([12, 16, 20, 24, 30])
    if c < 150_000:
        return rng.choice([5, 6, 8, 10, 12])
    return rng.choice([2, 3, 4, 5])


def main():
    ap = argparse.ArgumentParser(description="Genera compras de demostración")
    ap.add_argument("--bodega", required=True, help="Código de bodega (YOP, VIL, MON, AGZ)")
    ap.add_argument("--dia", required=True, help="YYYY-MM-DD u 'hoy'")
    ap.add_argument("--productos", type=int, default=60, help="Cuántos SKU entran")
    ap.add_argument("--por-orden", type=int, default=25, help="Renglones por orden de compra")
    ap.add_argument("--semilla", type=int, default=None)
    ap.add_argument("--simular", action="store_true")
    args = ap.parse_args()

    objetivo = GV.dia_pedido(args.dia)
    rng = random.Random(args.semilla if args.semilla is not None else
                        objetivo.toordinal() * 31 + sum(map(ord, args.bodega)))

    api = Api()

    st, bodegas = api.get("/inventario/bodegas")
    if st >= 400:
        raise SystemExit(f"No se pudieron leer las bodegas: {bodegas}")
    bodega = next((b for b in bodegas if b["codigo"] == args.bodega), None)
    if not bodega:
        raise SystemExit(f"No existe la bodega {args.bodega}")

    st, terceros = api.get("/gestion/terceros?rol=proveedor")
    proveedores = [t for t in (terceros or []) if t.get("esProveedor")]
    if not proveedores:
        raise SystemExit("No hay proveedores registrados")

    catalogo = productos_aptos(api)
    if not catalogo:
        raise SystemExit("No hay productos aptos para comprar")

    elegidos = rng.sample(catalogo, min(args.productos, len(catalogo)))
    lotes = [elegidos[i:i + args.por_orden] for i in range(0, len(elegidos), args.por_orden)]

    print(f"Bodega {args.bodega} · {objetivo} · {len(elegidos)} SKU en {len(lotes)} órdenes")
    if args.simular:
        for i, grupo in enumerate(lotes, 1):
            valor = sum(c["costo"] * cantidad_para(rng, c["costo"]) for c in grupo)
            print(f"  orden {i}: {len(grupo)} renglones · ~${valor:,.0f}")
        return

    ordenes, con_cxp = [], 0
    for grupo in lotes:
        proveedor = rng.choice(proveedores)
        lineas = []
        for p in grupo:
            # ±6 % sobre el costo actual: mueve el promedio ponderado sin saltos.
            costo = int((p["costo"] * Decimal(str(rng.uniform(0.94, 1.06)))).to_integral_value())
            lineas.append({
                "productoId": p["id"], "udmId": p["udmId"],
                "cantidad": float(cantidad_para(rng, p["costo"])),
                "costoUnitario": float(max(1, costo)),
            })

        st, orden = api.post("/compras/ordenes", {
            "proveedorId": proveedor["id"], "bodegaId": bodega["id"], "lineas": lineas,
        })
        if st >= 400:
            print(f"  ⚠ no se pudo crear la orden: {orden}")
            continue

        a_credito = rng.random() < 0.34
        cuerpo = {
            "lineas": [{"ordenCompraLineaId": l["id"], "cantidad": float(l["cantidad"])}
                       for l in orden["lineas"]],
            "generarCxP": a_credito,
        }
        if a_credito:
            cuerpo["diasCredito"] = rng.choice([30, 30, 45, 60])
        st, recepcion = api.post(f"/compras/ordenes/{orden['id']}/recibir", cuerpo)
        if st >= 400:
            print(f"  ⚠ no se pudo recibir {orden.get('numero')}: {recepcion}")
            continue

        ordenes.append(orden["id"])
        con_cxp += 1 if a_credito else 0
        print(f"  {orden['numero']} · {proveedor['nombre'][:34]} · {len(lineas)} renglones"
              f"{' · a crédito' if a_credito else ''}")

    if not ordenes:
        print("No se creó ninguna compra.")
        return

    # ---- Retrofechado -------------------------------------------------------
    # La mercancía llega en horario de bodega, no a las 3 de la mañana.
    ordenes_sql = ",".join(f"'{o}'" for o in ordenes)
    hora = rng.randint(7, 15)
    GV.psql(f"""
BEGIN;
CREATE TEMP TABLE ajuste_oc ON COMMIT DROP AS
  SELECT o.id,
         (timestamp '{objetivo} {hora:02d}:00:00' + (random() * interval '90 minutes'))
           - o.creado_en AS delta
    FROM orden_compra o WHERE o.id IN ({ordenes_sql});

UPDATE recepcion r SET creado_en = r.creado_en + a.delta
  FROM ajuste_oc a WHERE r.orden_compra_id = a.id;
UPDATE movimiento_inventario m SET creado_en = m.creado_en + a.delta
  FROM ajuste_oc a, recepcion r
 WHERE r.orden_compra_id = a.id AND m.ref_tipo = 'RECEPCION' AND m.ref_id = r.id;
UPDATE cuenta_por_pagar c
   SET creado_en = c.creado_en + a.delta,
       fecha_vencimiento = c.fecha_vencimiento + a.delta
  FROM ajuste_oc a WHERE c.orden_compra_id = a.id;
UPDATE orden_compra o
   SET creado_en = o.creado_en + a.delta, actualizado_en = o.actualizado_en + a.delta
  FROM ajuste_oc a WHERE o.id = a.id;
COMMIT;
""")

    print(f"✔ {len(ordenes)} órdenes recibidas y fechadas el {objetivo}"
          f" ({con_cxp} a crédito)")


if __name__ == "__main__":
    main()
