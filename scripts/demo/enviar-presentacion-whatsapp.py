#!/usr/bin/env python3
"""
Envía un PDF por WhatsApp usando las credenciales Kapso de un sistema ya
configurado (por defecto, las del chatbot de /home/dev/saves).

Se hace en los dos pasos que exige la Cloud API de Meta:
  1) subir el binario a /media  → mediaId
  2) enviar un mensaje type:document que referencia ese mediaId

⚠️ LA REGLA QUE MANDA AQUÍ: Meta solo deja enviar mensajes libres (los que no son
plantilla aprobada) dentro de las 24 horas siguientes al ÚLTIMO mensaje que la
persona le escribió al número. Fuera de esa ventana la API responde 422 y no hay
forma de forzarlo: un PDF no se puede mandar como plantilla de texto.

Por eso existe `--esperar`: sube el archivo UNA vez (el mediaId vive 30 días) y
reintenta el envío cada pocos minutos hasta que la persona escriba y la ventana
se abra. Así basta con que conteste "hola" al número del bot.

Uso:
    export KAPSO_API_KEY=… KAPSO_PHONE_NUMBER_ID=…
    python3 scripts/demo/enviar-presentacion-whatsapp.py --a 573001234567
    python3 scripts/demo/enviar-presentacion-whatsapp.py --a 573001234567 --esperar 8
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE_POR_DEFECTO = "https://api.kapso.ai/meta/whatsapp"
PDF_POR_DEFECTO = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "..", "Presentacion-ERP-Ferreteria.pdf"
)


def pedir(url, cuerpo, tipo, clave):
    req = urllib.request.Request(url, data=cuerpo, method="POST")
    req.add_header("X-API-Key", clave)
    req.add_header("Content-Type", tipo)
    # Cloudflare, delante de la API, rechaza el user-agent por defecto de urllib
    # con un 403 "error code: 1010".
    req.add_header("User-Agent", "Mozilla/5.0 (X11; Linux x86_64) envio-pdf/1.0")
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            texto = r.read().decode()
            return r.status, (json.loads(texto) if texto else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()
    except Exception as e:  # red caída: se trata como reintentable
        return 0, str(e)


def subir(datos, nombre, cfg):
    limite = "----" + uuid.uuid4().hex
    cuerpo = b""
    for k, v in (("messaging_product", "whatsapp"), ("type", "application/pdf")):
        cuerpo += f"--{limite}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode()
    cuerpo += (f"--{limite}\r\nContent-Disposition: form-data; name=\"file\"; "
               f"filename=\"{nombre}\"\r\nContent-Type: application/pdf\r\n\r\n").encode()
    cuerpo += datos + f"\r\n--{limite}--\r\n".encode()
    st, r = pedir(f"{cfg['base']}/{cfg['ver']}/{cfg['phone']}/media",
                  cuerpo, f"multipart/form-data; boundary={limite}", cfg["key"])
    if st >= 400 or not isinstance(r, dict) or not r.get("id"):
        raise SystemExit(f"No se pudo subir el archivo ({st}): {str(r)[:300]}")
    return r["id"]


def enviar(media_id, nombre, destino, texto, cfg):
    cuerpo = json.dumps({
        "messaging_product": "whatsapp",
        "to": destino,
        "type": "document",
        "document": {"id": media_id, "filename": nombre, "caption": texto},
    }).encode()
    return pedir(f"{cfg['base']}/{cfg['ver']}/{cfg['phone']}/messages",
                 cuerpo, "application/json", cfg["key"])


def ventana_cerrada(respuesta):
    return "24-hour window" in str(respuesta) or "131047" in str(respuesta)


def main():
    ap = argparse.ArgumentParser(description="Envía un PDF por WhatsApp (Kapso / Cloud API)")
    ap.add_argument("--a", required=True, help="Destino en E.164 sin '+' (ej. 573001234567)")
    ap.add_argument("--pdf", default=PDF_POR_DEFECTO)
    ap.add_argument("--nombre", default="Presentacion-Sistema-Ferreterias.pdf")
    ap.add_argument("--texto", default="Presentación comercial del sistema de gestión para "
                                       "ferreterías (9 páginas, sin precios).")
    ap.add_argument("--esperar", type=float, default=0,
                    help="Horas a esperar reintentando si la ventana de 24 h está cerrada")
    ap.add_argument("--intervalo", type=int, default=180, help="Segundos entre reintentos")
    args = ap.parse_args()

    cfg = {
        "key": os.environ.get("KAPSO_API_KEY"),
        "phone": os.environ.get("KAPSO_PHONE_NUMBER_ID"),
        "base": os.environ.get("KAPSO_BASE_URL") or BASE_POR_DEFECTO,
        "ver": os.environ.get("KAPSO_GRAPH_VERSION") or "v24.0",
    }
    if not cfg["key"] or not cfg["phone"]:
        raise SystemExit("Faltan KAPSO_API_KEY / KAPSO_PHONE_NUMBER_ID en el entorno")

    datos = open(os.path.abspath(args.pdf), "rb").read()
    destino = "".join(c for c in args.a if c.isdigit())

    # Se sube UNA sola vez aunque haya que reintentar: el mediaId dura 30 días.
    media_id = subir(datos, args.nombre, cfg)
    print(f"[{time.strftime('%H:%M:%S')}] archivo subido ({len(datos)/1024:.0f} KB) id={media_id}",
          flush=True)

    limite = time.time() + args.esperar * 3600
    while True:
        st, r = enviar(media_id, args.nombre, destino, args.texto, cfg)
        if 200 <= st < 300:
            print(f"[{time.strftime('%H:%M:%S')}] ENVIADO a {destino}: {str(r)[:200]}", flush=True)
            return 0
        if not ventana_cerrada(r) and st != 0:
            print(f"[{time.strftime('%H:%M:%S')}] FALLÓ ({st}): {str(r)[:300]}", flush=True)
            return 2
        if time.time() >= limite:
            print(f"[{time.strftime('%H:%M:%S')}] la ventana de 24 h siguió cerrada; no se envió.",
                  flush=True)
            return 3
        print(f"[{time.strftime('%H:%M:%S')}] ventana cerrada; reintento en {args.intervalo}s",
              flush=True)
        time.sleep(args.intervalo)


if __name__ == "__main__":
    sys.exit(main())
