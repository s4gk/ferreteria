#!/usr/bin/env python3
"""Prospectos de ropa en Colombia sin tienda virtual.

Flujo (cada paso guarda en SQLite y se puede reanudar):

  1. buscar   -> consulta Google Places (API oficial) por ciudad x consulta
  2. analizar -> abre la web de cada negocio y detecta si vende en linea
  3. exportar -> CSV con los prospectos (sin web / solo redes / web sin tienda)

Uso:
  export GOOGLE_PLACES_API_KEY=...
  python3 prospectos_ropa.py buscar --max-ciudades 5      # prueba barata
  python3 prospectos_ropa.py buscar                       # toda Colombia
  python3 prospectos_ropa.py analizar --hilos 20
  python3 prospectos_ropa.py exportar --salida prospectos.csv

Costo: Text Search con el campo websiteUri se factura como SKU "Enterprise".
Revise precios y ponga un tope de gasto en Google Cloud antes de correr todo.
"""
import argparse
import concurrent.futures as cf
import csv
import os
import re
import sqlite3
import sys
import time
from urllib.parse import urlparse

import requests

DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "prospectos.db")
URL_PLACES = "https://places.googleapis.com/v1/places:searchText"
CAMPOS = ",".join([
    "places.id", "places.displayName", "places.formattedAddress",
    "places.nationalPhoneNumber", "places.websiteUri", "places.googleMapsUri",
    "places.businessStatus", "places.types", "places.rating",
    "places.userRatingCount", "nextPageToken",
])

CONSULTAS = [
    "tienda de ropa", "boutique de ropa", "marca de ropa",
    "confecciones", "ropa deportiva", "ropa para mujer", "ropa para hombre",
]

# Capitales y ciudades intermedias. Se puede reemplazar con --ciudades-archivo.
CIUDADES = [
    "Bogotá", "Medellín", "Cali", "Barranquilla", "Cartagena", "Cúcuta",
    "Bucaramanga", "Pereira", "Santa Marta", "Ibagué", "Manizales", "Villavicencio",
    "Pasto", "Montería", "Neiva", "Armenia", "Valledupar", "Popayán", "Sincelejo",
    "Tunja", "Riohacha", "Florencia", "Yopal", "Quibdó", "Arauca", "San Andrés",
    "Soacha", "Bello", "Itagüí", "Envigado", "Sabaneta", "Rionegro", "Palmira",
    "Buenaventura", "Tuluá", "Buga", "Cartago", "Dosquebradas", "Floridablanca",
    "Girón", "Piedecuesta", "Barrancabermeja", "Soledad", "Malambo", "Magangué",
    "Maicao", "Ipiales", "Tumaco", "Duitama", "Sogamoso", "Chía", "Zipaquirá",
    "Facatativá", "Fusagasugá", "Girardot", "Ocaña", "Pamplona", "Apartadó",
    "Turbo", "Sahagún", "Lorica", "Ciénaga", "Aguachica", "La Dorada",
]

REDES = {
    "instagram.com", "facebook.com", "fb.com", "fb.me", "tiktok.com", "linktr.ee",
    "wa.me", "api.whatsapp.com", "whatsapp.com", "twitter.com", "x.com",
    "youtube.com", "linkin.bio", "beacons.ai", "bio.link", "msha.ke",
    "google.com", "business.site", "wa.link",
}

# Si aparece cualquiera en el HTML, el sitio tiene tienda en linea.
MARCAS_TIENDA = [
    r"cdn\.shopify\.com", r"myshopify\.com", r"woocommerce", r"wc-ajax",
    r"tiendanube", r"nuvemshop", r"mitiendanube", r"vtex(assets|commerce)?",
    r"wixstores", r"wix-?ecommerce", r"mercadoshops", r"prestashop",
    r"magento", r"bigcommerce", r"jumpseller", r"empretienda", r"ecwid",
    r"squarespace-commerce", r"add[-_ ]to[-_ ]cart", r"agregar al carrito",
    r"a[ñn]adir al carrito", r"ver carrito", r"mi carrito", r"/cart\b", r"/carrito\b",
    r"/checkout\b", r"wompi", r"epayco", r"payu", r"mercadopago", r"addi\.co",
    r"sistecredito", r"openpay", r"paymentez", r"placetopay",
]
RE_TIENDA = re.compile("|".join(MARCAS_TIENDA), re.I)
RE_ENLACE_TIENDA = re.compile(
    r'href=["\']([^"\']*(?:tienda|shop|productos?|catalogo|coleccion)[^"\']*)["\']', re.I)
RE_TIPO_ROPA = re.compile(r"cloth|apparel|fashion|boutique|shoe|jewel|textile", re.I)
RE_NOMBRE_ROPA = re.compile(
    r"ropa|moda|boutique|confecci|jeans|camis|vestid|lencer|deport|outfit|fashion|wear|style|textil",
    re.I)
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}


def conectar():
    con = sqlite3.connect(DB)
    con.execute("""CREATE TABLE IF NOT EXISTS negocio(
        id TEXT PRIMARY KEY, nombre TEXT, direccion TEXT, telefono TEXT, web TEXT,
        maps TEXT, tipos TEXT, rating REAL, resenas INTEGER, ciudad TEXT,
        estado_web TEXT, detalle TEXT)""")
    con.execute("CREATE TABLE IF NOT EXISTS hecho(ciudad TEXT, consulta TEXT, PRIMARY KEY(ciudad, consulta))")
    return con


# ---------- 1. buscar ----------
def buscar_una(clave, texto):
    """Devuelve todos los lugares de una consulta (hasta 3 paginas = 60)."""
    lugares, token = [], None
    for _ in range(3):
        cuerpo = {"textQuery": texto, "languageCode": "es", "regionCode": "CO", "pageSize": 20}
        if token:
            cuerpo["pageToken"] = token
        for intento in range(4):
            r = requests.post(URL_PLACES, json=cuerpo, timeout=30, headers={
                "X-Goog-Api-Key": clave, "X-Goog-FieldMask": CAMPOS})
            if r.status_code in (429, 500, 503):
                time.sleep(2 ** intento)
                continue
            break
        if r.status_code != 200:
            raise RuntimeError(f"Places {r.status_code}: {r.text[:300]}")
        datos = r.json()
        lugares += datos.get("places", [])
        token = datos.get("nextPageToken")
        if not token:
            break
        time.sleep(1.5)
    return lugares


def es_ropa(p):
    tipos = " ".join(p.get("types", []))
    nombre = p.get("displayName", {}).get("text", "")
    return bool(RE_TIPO_ROPA.search(tipos) or RE_NOMBRE_ROPA.search(nombre))


def cmd_buscar(a):
    clave = os.environ.get("GOOGLE_PLACES_API_KEY")
    if not clave:
        sys.exit("Falta GOOGLE_PLACES_API_KEY")
    ciudades = CIUDADES
    if a.ciudades_archivo:
        ciudades = [l.strip() for l in open(a.ciudades_archivo, encoding="utf-8") if l.strip()]
    ciudades = ciudades[: a.max_ciudades] if a.max_ciudades else ciudades
    consultas = CONSULTAS[: a.max_consultas] if a.max_consultas else CONSULTAS
    con = conectar()
    nuevos = 0
    for ciudad in ciudades:
        for consulta in consultas:
            if con.execute("SELECT 1 FROM hecho WHERE ciudad=? AND consulta=?", (ciudad, consulta)).fetchone():
                continue
            lugares = buscar_una(clave, f"{consulta} en {ciudad}, Colombia")
            for p in lugares:
                if p.get("businessStatus", "OPERATIONAL") != "OPERATIONAL" or not es_ropa(p):
                    continue
                cur = con.execute(
                    "INSERT OR IGNORE INTO negocio(id,nombre,direccion,telefono,web,maps,tipos,rating,resenas,ciudad)"
                    " VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (p["id"], p.get("displayName", {}).get("text"), p.get("formattedAddress"),
                     p.get("nationalPhoneNumber"), p.get("websiteUri"), p.get("googleMapsUri"),
                     ",".join(p.get("types", [])), p.get("rating"), p.get("userRatingCount"), ciudad))
                nuevos += cur.rowcount
            con.execute("INSERT INTO hecho VALUES(?,?)", (ciudad, consulta))
            con.commit()
            print(f"{ciudad:<18} {consulta:<20} {len(lugares):>3} lugares  (nuevos acumulados: {nuevos})")
    total = con.execute("SELECT COUNT(*) FROM negocio").fetchone()[0]
    print(f"\nListo. Negocios en la base: {total}")


# ---------- 2. analizar ----------
def dominio(url):
    h = (urlparse(url if "//" in url else "//" + url).hostname or "").lower()
    return h[4:] if h.startswith("www.") else h


def bajar(url):
    r = requests.get(url, headers=UA, timeout=12, allow_redirects=True)
    r.raise_for_status()
    return r.url, r.text[:600_000]


def clasificar(web):
    """-> (estado, detalle)"""
    if not web:
        return "sin_web", ""
    d = dominio(web)
    if any(d == s or d.endswith("." + s) for s in REDES):
        return "solo_redes", d
    try:
        final, html = bajar(web)
    except Exception as e:  # noqa: BLE001 - cualquier fallo de red cuenta como web caida
        return "web_caida", type(e).__name__
    m = RE_TIENDA.search(html)
    if m:
        return "web_con_tienda", m.group(0).lower()
    # Segunda oportunidad: una pagina interna de tienda/catalogo.
    e = RE_ENLACE_TIENDA.search(html)
    if e:
        try:
            from urllib.parse import urljoin
            _, html2 = bajar(urljoin(final, e.group(1)))
            m = RE_TIENDA.search(html2)
            if m:
                return "web_con_tienda", m.group(0).lower()
        except Exception:  # noqa: BLE001
            pass
    return "web_sin_tienda", ""


def cmd_analizar(a):
    con = conectar()
    filas = con.execute("SELECT id, web FROM negocio WHERE estado_web IS NULL").fetchall()
    print(f"Por analizar: {len(filas)}")
    hechos = 0
    with cf.ThreadPoolExecutor(a.hilos) as ex:
        futuros = {ex.submit(clasificar, w): i for i, w in filas}
        for f in cf.as_completed(futuros):
            estado, detalle = f.result()
            con.execute("UPDATE negocio SET estado_web=?, detalle=? WHERE id=?", (estado, detalle, futuros[f]))
            hechos += 1
            if hechos % 100 == 0:
                con.commit()
                print(f"  {hechos}/{len(filas)}")
    con.commit()
    for estado, n in con.execute("SELECT estado_web, COUNT(*) FROM negocio GROUP BY 1 ORDER BY 2 DESC"):
        print(f"{estado:<16} {n}")


# ---------- 3. exportar ----------
def cmd_exportar(a):
    con = conectar()
    estados = a.estados.split(",")
    q = ",".join("?" * len(estados))
    filas = con.execute(
        f"SELECT nombre,ciudad,direccion,telefono,web,estado_web,rating,resenas,maps FROM negocio "
        f"WHERE estado_web IN ({q}) ORDER BY COALESCE(resenas,0) DESC", estados).fetchall()
    with open(a.salida, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow(["nombre", "ciudad", "direccion", "telefono", "web", "estado_web", "rating", "resenas", "maps"])
        w.writerows(filas)
    print(f"{len(filas)} prospectos -> {a.salida}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="cmd", required=True)
    b = s.add_parser("buscar")
    b.add_argument("--max-ciudades", type=int, default=0)
    b.add_argument("--max-consultas", type=int, default=0)
    b.add_argument("--ciudades-archivo")
    b.set_defaults(fn=cmd_buscar)
    an = s.add_parser("analizar")
    an.add_argument("--hilos", type=int, default=15)
    an.set_defaults(fn=cmd_analizar)
    e = s.add_parser("exportar")
    e.add_argument("--salida", default="prospectos.csv")
    e.add_argument("--estados", default="sin_web,solo_redes,web_sin_tienda")
    e.set_defaults(fn=cmd_exportar)
    a = p.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
