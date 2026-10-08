# Dominio + HTTPS real

Hoy el ERP se publica con un **certificado self-signed** (socat en `:4100`), así
que el navegador muestra siempre la advertencia de "conexión no privada". Sirve
para revisar, pero un cliente pagando no lo acepta.

Este documento deja los pasos exactos. **Todo lo de aquí necesita `sudo`**, que
en este servidor pide contraseña, así que lo tiene que ejecutar una persona.
La configuración ya está escrita: es copiar, sustituir dos valores y recargar.

---

## Lo que ya está listo

| Requisito | Estado |
|---|---|
| Apache escuchando en 80/443 | ✅ ya corre en este servidor |
| Módulos `proxy`, `proxy_http`, `ssl`, `headers`, `rewrite` | ✅ habilitados |
| `certbot` instalado | ✅ `/usr/bin/certbot` |
| vhost del ERP | ✅ `deploy/apache-ferreteria.conf.example` |
| `trust proxy` en la API (IP real en auditoría y rate limit) | ✅ ya configurado |
| Certificados Let's Encrypt | ❌ ninguno emitido todavía |

## Lo que hay que conseguir primero

1. **Un dominio o subdominio** (p. ej. `erp.tudominio.com`).
2. **Un registro DNS tipo A** apuntando a `89.117.146.226`.
   Esperar a que resuelva antes de seguir — Let's Encrypt valida por HTTP y
   falla si el DNS todavía no propagó:
   ```bash
   dig +short erp.tudominio.com     # debe responder 89.117.146.226
   ```

---

## Pasos

### 1. Instalar el vhost

```bash
cd /home/dev/ferreteria
sudo cp deploy/apache-ferreteria.conf.example /etc/apache2/sites-available/ferreteria.conf
sudo sed -i 's/erp\.tudominio\.com/EL_DOMINIO_REAL/g' /etc/apache2/sites-available/ferreteria.conf
# Si es una instancia de producción (no la demo), ajustar también el puerto del
# Next: el WEB_PORT que imprimió scripts/instalar-produccion.sh.
sudo a2ensite ferreteria
sudo apache2ctl configtest      # debe decir "Syntax OK"
sudo systemctl reload apache2
```

### 2. Emitir el certificado

```bash
sudo certbot --apache -d EL_DOMINIO_REAL
```

certbot rellena solo las rutas de `SSLCertificateFile`/`SSLCertificateKeyFile` e
instala la renovación automática. Verificar que la renovación quedó armada:

```bash
sudo certbot renew --dry-run
systemctl list-timers | grep certbot
```

### 3. Apuntar la aplicación al dominio

En `ecosystem.config.js` (demo) o `ecosystem.<instancia>.config.js` (producción),
cambiar el origen permitido de CORS por el dominio:

```js
API_CORS_ORIGIN: 'https://EL_DOMINIO_REAL',
```

Y recargar:

```bash
pm2 delete ferreteria-api && pm2 start ecosystem.config.js --only ferreteria-api
pm2 save
```

> Se usa `delete` + `start` a propósito: `pm2 restart --update-env` pierde
> `API_PORT` y el proceso choca con otra app del servidor.

### 4. Retirar el TLS self-signed

Ya no hace falta el terminador socat de `:4100` — y dejarlo abierto es una
puerta de más al mismo sistema, sin las cabeceras de seguridad del vhost:

```bash
pm2 delete ferreteria-tls
pm2 save
```

Luego, en `ecosystem.config.js`, borrar el bloque de la app `ferreteria-tls`
(está comentado con el motivo por el que existía) para que no vuelva a
levantarse en el próximo `pm2 start ecosystem.config.js`.

### 5. Comprobar

```bash
curl -sI https://EL_DOMINIO_REAL/login | head -3          # 200, sin -k
curl -s  https://EL_DOMINIO_REAL/api/health               # {"status":"ok",…}
```

Y en el navegador: candado sin advertencias, y entrar al POS y hacer una venta
de prueba. Después de esto, **la IP cruda `https://89.117.146.226:4100` deja de
funcionar** — avisar a quien la tuviera guardada.

---

## Notas

- **Una instancia por cliente = un subdominio por cliente.** Cada una necesita su
  propio vhost (copiar el ejemplo, cambiar `ServerName` y el puerto del Next) y
  su propio `-d` en certbot. Pueden convivir en el mismo Apache.
- **La API nunca se publica directo.** Todo entra por el Next, que la sirve en el
  mismo origen. Publicar el `:4110` expondría Swagger y rompería el diseño
  same-origin del que depende la cookie de sesión.
- **Si el firewall del proveedor cambia**, recordar que solo deja entrar 80 y
  443 — que es justo lo que usa esta configuración (el `:4100` de hoy funciona
  porque también estaba abierto).
