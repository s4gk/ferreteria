"""Cliente HTTP mínimo para probar la API de ferretería sin dependencias."""
import json
import os
import tempfile
import urllib.request
import urllib.error

BASE = "http://127.0.0.1:4110/api"

# El login está limitado a 10 intentos/minuto a propósito (defensa contra fuerza
# bruta). La batería completa son varias pruebas, cada una en su propio proceso,
# así que si cada una hiciera login la suite se tumbaba sola con 429.
# Solución: los procesos comparten el token por un archivo temporal; solo se
# vuelve a autenticar si el token guardado ya no sirve.
CACHE = os.path.join(tempfile.gettempdir(), "ferreteria-e2e-token.json")


class Api:
    def __init__(self, email="admin@ferreteria.local", password="admin1234", codigo=None):
        self.token = self._token_cacheado(email)
        if self.token and self._token_sirve():
            return

        body = {"email": email, "password": password}
        if codigo:
            body["codigo"] = codigo
        st, r = self._raw("POST", "/auth/login", body, None)
        if st == 429:
            raise SystemExit(
                "login limitado (429). Espera un minuto: el rate limit del login "
                "es una defensa real, no un fallo."
            )
        if st >= 400:
            raise SystemExit(f"login falló ({st}): {r}")
        self.token = r["accessToken"]
        self._guardar(email)

    def _token_cacheado(self, email):
        try:
            with open(CACHE) as f:
                datos = json.load(f)
            return datos.get(email)
        except Exception:
            return None

    def _token_sirve(self):
        st, _ = self._raw("POST", "/auth/me", {}, self.token)
        return st < 400

    def _guardar(self, email):
        try:
            datos = {}
            if os.path.exists(CACHE):
                with open(CACHE) as f:
                    datos = json.load(f)
            datos[email] = self.token
            with open(CACHE, "w") as f:
                json.dump(datos, f)
            os.chmod(CACHE, 0o600)
        except Exception:
            pass  # el cache es una optimización, no una obligación

    def _raw(self, method, path, body, token, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(BASE + path, data=data, method=method)
        req.add_header("content-type", "application/json")
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        if token:
            req.add_header("authorization", "Bearer " + token)
        try:
            with urllib.request.urlopen(req) as resp:
                raw = resp.read().decode()
                return resp.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            raw = e.read().decode()
            try:
                return e.code, json.loads(raw)
            except Exception:
                return e.code, raw

    def get(self, path):
        return self._raw("GET", path, None, self.token)

    def post(self, path, body=None, headers=None):
        return self._raw("POST", path, body or {}, self.token, headers)

    def patch(self, path, body=None):
        return self._raw("PATCH", path, body or {}, self.token)

    def delete(self, path):
        return self._raw("DELETE", path, None, self.token)


def show(label, res):
    st, body = res
    print(f"  [{st}] {label}")
    return st, body


FALLOS = []


def check(label, cond, extra=""):
    print(("  ✔ " if cond else "  ✘ ") + label + (f"  {extra}" if extra else ""))
    if not cond:
        FALLOS.append(label)
    return cond


def resumen():
    """Imprime el veredicto final y devuelve el nº de fallos."""
    if FALLOS:
        print(f"\n✘ {len(FALLOS)} FALLO(S):")
        for f in FALLOS:
            print(f"   - {f}")
    else:
        print("\n✔ Todo en verde.")
    return len(FALLOS)
