#!/usr/bin/env python3
"""
Genera ventas realistas en la base de DEMO para que el sistema tenga algo que
contar cuando se le enseñe a un cliente.

Por qué existe: la demo se llenaba sola con lo que dejaban las pruebas E2E —días
enteros sin una venta y, en cambio, picos absurdos de la prueba de carga (348
tiquetes de $2.800 en cuatro minutos). El panel de inicio abre en $0 y los
reportes muestran una sierra sin sentido: lo peor que puede pasar delante de un
posible cliente.

Cómo funciona: las ventas se crean por la API REAL (`POST /api/ventas`), con su
turno de caja abierto y cerrado como lo haría una cajera, así que descuentan
kardex, liquidan IVA, generan cartera y pasan por la DIAN simulada igual que una
venta de verdad. NO se inventa nada por SQL. Lo único que se toca por base de
datos es la FECHA, para poder repartir las ventas en días pasados (la API
siempre estampa "ahora").

Cuidados que explican el código:
  · Los precios se redondean a pesos enteros. Con precio y cantidad enteros el
    IVA cae exacto en dos decimales y el pago puede ir por el total EXACTO. Pagar
    de más rompe el invariante "ninguna factura tiene pagos por encima de su
    total"; pagar de menos revienta con 400.
  · Se lleva la cuenta del stock localmente y se deja un colchón por producto:
    si la demo se queda sin existencias, el POS empieza a mostrar "Sin stock"
    justo en la reunión.
  · Se saltan los productos con lote, con serie y los de servicio: piden
    trazabilidad y aquí no aporta nada al escaparate.

Uso:
    python3 scripts/demo/generar-ventas.py --dia 2026-08-05 --ventas 35
    python3 scripts/demo/generar-ventas.py --dia hoy --ventas 22
    python3 scripts/demo/generar-ventas.py --dia hoy --ventas 20 --simular
"""
import argparse
import os
import random
import re
import subprocess
import sys
import tempfile
from datetime import date, datetime, timedelta
from decimal import Decimal

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "e2e"))
from api import Api  # noqa: E402

RAIZ = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")

# Tarifas de IVA por clasificación (las mismas que aplica ImpuestosService).
TARIFA = {"GRAVADO_19": Decimal("0.19"), "GRAVADO_5": Decimal("0.05")}

# Reparto de medios de pago de una ferretería de mostrador: manda el efectivo,
# el datáfono pesa, la transferencia menos y el crédito es para el contratista
# conocido.
MEDIOS = (["EFECTIVO"] * 60) + (["DATAFONO"] * 22) + (["TRANSFERENCIA"] * 12) + (["CREDITO"] * 6)

# Colchón de unidades que nunca se venden, para que el catálogo no quede en cero.
COLCHON = 5


def url_bd():
    with open(os.path.join(RAIZ, ".env")) as f:
        for linea in f:
            if linea.startswith("DATABASE_URL="):
                return linea.split("=", 1)[1].strip().strip('"')
    raise SystemExit("No se encontró DATABASE_URL en .env")


def psql(sql):
    """Ejecuta SQL contra la base de la demo. Solo se usa para retrofechar."""
    url = url_bd()
    m = re.match(r"postgresql://([^:]+):([^@]+)@([^:]+):(\d+)/([^?]+)", url)
    if not m:
        raise SystemExit(f"DATABASE_URL con formato inesperado: {url[:40]}…")
    usuario, clave, host, puerto, base = m.groups()
    entorno = dict(os.environ, PGPASSWORD=clave)
    with tempfile.NamedTemporaryFile("w", suffix=".sql", delete=False) as f:
        f.write(sql)
        ruta = f.name
    try:
        r = subprocess.run(
            ["psql", "-h", host, "-p", puerto, "-U", usuario, "-d", base,
             "-v", "ON_ERROR_STOP=1", "-f", ruta],
            capture_output=True, text=True, env=entorno,
        )
        if r.returncode != 0:
            raise SystemExit(f"psql falló: {r.stderr[-500:]}")
        return r.stdout
    finally:
        os.unlink(ruta)


def dia_pedido(texto):
    if texto in ("hoy", "today"):
        return date.today()
    return datetime.strptime(texto, "%Y-%m-%d").date()


def cargar_catalogo(api):
    """Productos vendibles sin trazabilidad, con su UDM base y precio en pesos."""
    st, productos = api.get("/inventario/productos")
    if st >= 400:
        raise SystemExit(f"No se pudo leer el catálogo: {productos}")
    aptos = []
    for p in productos:
        if not p.get("activo") or p.get("esServicio") or p.get("manejaLote") or p.get("manejaSerie"):
            continue
        precio = Decimal(str(p.get("precioVenta") or 0))
        if precio <= 0:
            continue
        base = next((u for u in p.get("udms", []) if u.get("esBase")), None)
        if not base:
            continue
        aptos.append({
            "id": p["id"],
            "sku": p["sku"],
            "nombre": p["nombre"],
            # Pesos enteros: así el IVA da exacto y el pago puede ir clavado.
            "precio": int(precio.to_integral_value()),
            "udmId": base["udmId"],
            "tarifa": TARIFA.get(p.get("clasificacionIva") or "", Decimal(0)),
        })
    return aptos


def stock_de(api, bodega_id, productos):
    ids = ",".join(p["id"] for p in productos)
    st, filas = api.get(f"/inventario/stock?bodegaId={bodega_id}&productoIds={ids}")
    if st >= 400:
        raise SystemExit(f"No se pudo leer el stock de {bodega_id}: {filas}")
    return {f["productoId"]: Decimal(str(f["cantidad"])) for f in filas}


def cerrar_turnos_colgados(api):
    """Un turno abierto de una corrida anterior impide abrir el de esta."""
    st, cajas = api.get("/cajas")
    for c in cajas or []:
        abierto = c.get("turnoAbierto")
        if abierto:
            api.post(f"/cajas/turnos/{abierto['id']}/cerrar", {"totalContado": 0})


def arma_venta(rng, catalogo, stock):
    """Un tiquete plausible: 1-4 renglones, cantidades de mostrador."""
    lineas, usados = [], set()
    for _ in range(rng.choices([1, 2, 3, 4], weights=[45, 30, 17, 8])[0]):
        candidatos = [p for p in catalogo
                      if p["id"] not in usados and stock.get(p["id"], Decimal(0)) > COLCHON]
        if not candidatos:
            break
        p = rng.choice(candidatos)
        disponible = int(stock[p["id"]]) - COLCHON
        # Cantidades bajas para lo caro, altas para lo barato: nadie compra 8
        # taladros ni un solo tornillo.
        tope = 3 if p["precio"] > 150_000 else (12 if p["precio"] < 15_000 else 6)
        cantidad = rng.randint(1, max(1, min(tope, disponible)))
        usados.add(p["id"])
        lineas.append((p, cantidad))
    return lineas


def total_de(lineas):
    """Mismo cálculo que el backend: base por renglón + IVA por su tarifa."""
    total = Decimal(0)
    for p, cantidad in lineas:
        base = Decimal(p["precio"]) * cantidad
        total += base + (base * p["tarifa"])
    return total.quantize(Decimal("0.01"))


def main():
    ap = argparse.ArgumentParser(description="Genera ventas de demostración")
    ap.add_argument("--dia", required=True, help="YYYY-MM-DD u 'hoy'")
    ap.add_argument("--ventas", type=int, default=30)
    ap.add_argument("--semilla", type=int, default=None)
    ap.add_argument("--simular", action="store_true", help="No crea nada; solo dice qué haría")
    args = ap.parse_args()

    objetivo = dia_pedido(args.dia)
    rng = random.Random(args.semilla if args.semilla is not None else objetivo.toordinal())

    api = Api()
    catalogo = cargar_catalogo(api)
    if len(catalogo) < 10:
        raise SystemExit(f"Solo hay {len(catalogo)} productos vendibles: revisa el catálogo")

    st, cajas = api.get("/cajas")
    cajas = [c for c in (cajas or []) if c.get("activa")]
    if not cajas:
        raise SystemExit("No hay cajas activas")
    # Dos o tres sedes vendiendo el mismo día: es lo que hace creíble el multi-sede.
    cajas = rng.sample(cajas, min(3, len(cajas)))

    st, clientes = api.get("/gestion/terceros?rol=cliente")
    clientes = [c for c in (clientes or []) if c.get("id")]

    print(f"Día {objetivo} · {args.ventas} ventas · {len(cajas)} sedes · "
          f"{len(catalogo)} productos vendibles")
    if args.simular:
        for c in cajas:
            print(f"  - {c['nombre']} ({c['bodega']['nombre']})")
        return

    cerrar_turnos_colgados(api)

    creadas = []          # (facturaId, hora del día)
    turnos = []           # (turnoId, efectivo cobrado)
    reparto = [args.ventas // len(cajas)] * len(cajas)
    for i in range(args.ventas % len(cajas)):
        reparto[i] += 1

    for caja, cuantas in zip(cajas, reparto):
        st, turno = api.post("/cajas/turnos/abrir", {"cajaId": caja["id"]})
        if st >= 400:
            print(f"  ⚠ no se pudo abrir {caja['nombre']}: {turno}")
            continue
        turno_id = turno["id"]
        bodega = caja["bodegaId"]
        stock = stock_de(api, bodega, catalogo)
        efectivo = Decimal(0)
        hechas = 0

        for _ in range(cuantas):
            lineas = arma_venta(rng, catalogo, stock)
            if not lineas:
                break
            total = total_de(lineas)
            medio = rng.choice(MEDIOS)
            cuerpo = {
                "bodegaId": bodega,
                "turnoCajaId": turno_id,
                "lineas": [{"productoId": p["id"], "udmId": p["udmId"],
                            "cantidad": float(c), "precioUnitario": float(p["precio"])}
                           for p, c in lineas],
            }
            if medio == "CREDITO" and clientes:
                cuerpo["terceroId"] = rng.choice(clientes)["id"]
                cuerpo["esCredito"] = True
                cuerpo["diasCredito"] = rng.choice([15, 30, 30, 45])
            else:
                if medio == "CREDITO":
                    medio = "EFECTIVO"
                # Uno de cada cinco tiquetes de contado va a nombre de un cliente
                # registrado: así la ficha del cliente tiene historia que enseñar.
                if clientes and rng.random() < 0.2:
                    cuerpo["terceroId"] = rng.choice(clientes)["id"]
                cuerpo["pagos"] = [{"metodo": medio, "monto": float(total)}]

            st, venta = api.post("/ventas", cuerpo)
            if st >= 400:
                # Lo normal aquí es un 409 por stock: se descarta el tiquete y se
                # sigue, no vale la pena tumbar la corrida por uno.
                continue
            for p, c in lineas:
                stock[p["id"]] = stock.get(p["id"], Decimal(0)) - Decimal(c)
            if cuerpo.get("pagos") and medio == "EFECTIVO":
                efectivo += total
            # Horario de ferretería: 7:30 a 18:30, con más movimiento a media
            # mañana y al final de la tarde.
            minuto = rng.choice(
                list(range(450, 720)) * 3 +   # 7:30-12:00
                list(range(780, 1110)) * 2    # 13:00-18:30
            )
            creadas.append((venta["id"], minuto))
            hechas += 1

        # La cajera cuenta lo que hay. Casi siempre cuadra; de vez en cuando
        # aparece un descuadre pequeño, que es lo que hace útil el arqueo.
        contado = Decimal(caja["fondoBase"]) + efectivo
        if rng.random() < 0.25:
            contado += Decimal(rng.choice([-5000, -2000, -1000, 1000, 2000]))
        st, cierre = api.post(f"/cajas/turnos/{turno_id}/cerrar", {"totalContado": float(contado)})
        turnos.append(turno_id)
        print(f"  {caja['nombre']}: {hechas} ventas · efectivo ${efectivo:,.0f}"
              f" · diferencia ${Decimal(str(cierre.get('resumen', {}).get('diferencia', 0))):,.0f}"
              if st < 400 else f"  {caja['nombre']}: {hechas} ventas (cierre falló: {cierre})")

    if not creadas:
        print("No se creó ninguna venta.")
        return

    # ---- Retrofechado -------------------------------------------------------
    # La API estampa "ahora"; aquí se corren las marcas de tiempo al día pedido.
    # Se calcula un delta POR FACTURA y se aplica a todo lo que cuelga de ella,
    # para que el kardex, los pagos y la cartera sigan contando la misma historia.
    valores = ",".join(
        f"('{fid}', timestamp '{objetivo} 00:00:00' + interval '{minuto} minutes')"
        for fid, minuto in creadas
    )
    turnos_sql = ",".join(f"'{t}'" for t in turnos) or "''"
    psql(f"""
BEGIN;
CREATE TEMP TABLE nuevo_ts(factura_id text PRIMARY KEY, ts timestamp) ON COMMIT DROP;
INSERT INTO nuevo_ts VALUES {valores};

CREATE TEMP TABLE ajuste ON COMMIT DROP AS
  SELECT n.factura_id, n.ts - f.creado_en AS delta
    FROM nuevo_ts n JOIN factura f ON f.id = n.factura_id;

UPDATE pago_linea p SET creado_en = p.creado_en + a.delta
  FROM ajuste a WHERE p.factura_id = a.factura_id;
UPDATE documento_fiscal d
   SET creado_en = d.creado_en + a.delta,
       actualizado_en = d.actualizado_en + a.delta,
       transmitido_en = d.transmitido_en + a.delta
  FROM ajuste a WHERE d.factura_id = a.factura_id;
UPDATE cuenta_por_cobrar c
   SET creado_en = c.creado_en + a.delta,
       fecha_vencimiento = c.fecha_vencimiento + a.delta
  FROM ajuste a WHERE c.factura_id = a.factura_id;
UPDATE movimiento_inventario m SET creado_en = m.creado_en + a.delta
  FROM ajuste a WHERE m.ref_tipo = 'FACTURA' AND m.ref_id = a.factura_id;
UPDATE factura f
   SET creado_en = f.creado_en + a.delta, actualizado_en = f.actualizado_en + a.delta
  FROM ajuste a WHERE f.id = a.factura_id;

-- El turno abre antes de la primera venta y cierra después de la última.
UPDATE turno_caja
   SET abierto_en = timestamp '{objetivo} 07:20:00',
       cerrado_en = timestamp '{objetivo} 18:45:00'
 WHERE id IN ({turnos_sql});
COMMIT;
""")

    print(f"✔ {len(creadas)} ventas creadas y fechadas el {objetivo}")


if __name__ == "__main__":
    main()
