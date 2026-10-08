# Sentry: cómo se activa y cómo se comprueba

Sentry avisa cuando algo se rompe **antes de que llame el cliente**. Sin él, un
error 500 a las 7 de la mañana de un sábado solo se descubre cuando alguien no
puede vender.

Todo el montaje es **no-op sin DSN**: en desarrollo y en la demo no se envía ni
un evento y no hay nada que configurar.

## 1. Crear el proyecto en Sentry

Un proyecto **por aplicación** (ferreteria, nexus, netrix…), no uno para todo:
así las alertas y la cuota van separadas y cuando llega un error se sabe de
inmediato de qué cliente es.

En sentry.io → *Create Project* → plataforma **Node.js** → copiar el DSN. Tiene
esta forma:

    https://<clave>@o123456.ingest.us.sentry.io/456789

Un DSN es público por diseño: solo permite **enviar** eventos, no leerlos. No es
un secreto que haya que proteger como una contraseña, pero igual va en
`.env.secretos` (que está en `.gitignore`).

## 2. Pegarlo

En `.env.secretos` de la raíz:

```ini
SENTRY_DSN="https://…"
SENTRY_ENV="production"
SENTRY_RELEASE="ferreteria@2026-08-07"   # opcional, para agrupar despliegues
NEXT_PUBLIC_SENTRY_DSN="https://…"       # el MISMO DSN
NEXT_PUBLIC_SENTRY_ENV="production"
```

Después:

```bash
# Servidor (API y worker): basta recargar, leen el DSN al arrancar.
pm2 startOrReload ecosystem.config.js --only ferreteria-api
pm2 startOrReload ecosystem.config.js --only ferreteria-worker

# Navegador: hay que RECOMPILAR (ver el aviso de abajo).
cd frontend
export $(grep -E '^NEXT_PUBLIC_SENTRY' ../.env.secretos | xargs)
npm run build
pm2 restart ferreteria-web
```

> ⚠️ **La trampa del frontend.** El DSN del navegador se incrusta en el bundle
> **en tiempo de compilación**, no al arrancar. Ponerlo en el entorno de pm2 y
> reiniciar **no hace nada**: el JavaScript ya salió compilado sin él. Por eso
> es `NEXT_PUBLIC_*` y por eso hay que volver a compilar. Es el mismo tipo de
> hueco que tuvimos con las credenciales de Kapso, que nunca llegaban al proceso
> porque pm2 no lee archivos `.env`.

## 3. Comprobar que de verdad llega

Configurar Sentry y *creer* que quedó bien es lo normal: se pega el DSN, nadie
vuelve a mirar, y el día del fallo real resulta que nunca llegó nada. Hay dos
comprobaciones:

```bash
# ¿Está activo en esta instancia?
curl -s localhost:4110/api/salud/observabilidad -H "Authorization: Bearer $TOKEN"
# → {"sentry":"activo","entorno":"production","release":"…"}

# Disparar un error de verdad y buscarlo en Sentry (responde 500 a propósito).
curl -X POST localhost:4110/api/salud/probar-sentry -H "Authorization: Bearer $TOKEN"
```

En el navegador, con la consola abierta:

```js
Sentry.captureException(new Error("prueba desde el navegador"))
```

## 4. Qué se envía y qué no

**Solo errores 5xx.** Los 4xx son de negocio (stock insuficiente, pago corto,
validación) y son parte del funcionamiento normal: mandarlos ahogaría lo
importante.

**Nunca salen datos sensibles.** `beforeSend` redacta credenciales
(`password`, `token`, `authorization`…) y datos personales (`documento`,
`telefono`, `email`, `direccion`), y se borran cookies y cabeceras. Es una
obligación además de una buena práctica: la Ley 1581 no permite mandar cédulas
y teléfonos de clientes a un tercero solo para depurar.

> ⚠️ **Ojo con el cuerpo de la petición.** Sentry entrega `request.data` como
> **texto crudo**, no como objeto. La primera versión de esto lo pasaba por el
> limpiador tal cual, así que no redactaba nada y **la contraseña viajaba en
> claro**. Se descubrió probando contra un Sentry falso local, no leyendo el
> código. Está cubierto por `instrument.spec.ts`; si toca ese archivo, corra los
> tests.

**Se filtra el ruido**: conexiones cortadas, pestañas cerradas a mitad de
petición, `ResizeObserver`, y los errores que inyectan las extensiones del
navegador del usuario (que serían el 90 % de lo que llega).

## 5. Stack traces legibles del navegador (opcional)

Sin esto, un error del navegador se ve como código minificado. Para arreglarlo
hace falta un token de Sentry:

```ini
SENTRY_ORG="su-organizacion"
SENTRY_PROJECT="ferreteria"
SENTRY_AUTH_TOKEN="sntrys_…"    # Settings → Auth Tokens, permiso project:releases
```

Con el token puesto, `npm run build` sube los source maps y **los borra del
servidor** — si quedaran servidos públicamente, cualquiera podría reconstruir el
código fuente.

## 6. Cómo probarlo sin tocar el Sentry real

Hay un servidor falso que acepta los envelopes del SDK y los imprime. Sirve para
verificar que la aplicación *realmente envía* y que la redacción funciona, sin
gastar cuota ni ensuciar el proyecto de producción:

```bash
node scripts/sentry-falso.js &          # escucha en :9911
SENTRY_DSN='http://llavefalsa@127.0.0.1:9911/1' node apps/api/dist/main.js
# los eventos aparecen en /tmp/sentry-falso-eventos.jsonl
```

Es la misma técnica con la que se verificó el envío por Kapso.

## 7. Alertas

Un Sentry que nadie mira sirve igual que no tenerlo. En el proyecto, en
*Alerts → Create Alert*, lo mínimo útil:

- **Issue nuevo** → correo o WhatsApp inmediato.
- **Más de N errores en 5 minutos** → algo se rompió del todo.

Sin alertas configuradas hay que entrar a mirar, y nadie entra a mirar.
