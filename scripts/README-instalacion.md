# Instalación y entornos

## Los dos entornos

| | Demo / revisión | Producción (por cliente) |
|---|---|---|
| Configuración pm2 | `ecosystem.config.js` | `ecosystem.<instancia>.config.js` (generado) |
| Secretos | dentro del propio archivo | `.env.<instancia>`, permisos 600, fuera de git |
| Base de datos | `ferreteria` | `ferreteria_<instancia>` |
| Datos | demo (usuarios y facturas de ejemplo) | solo lo fundacional; el resto lo carga el operador |
| 2FA del administrador | apagado | **obligatorio** |
| Swagger | disponible | apagado |
| Reintento DIAN | por defecto | encendido |

Ambos conviven en el mismo servidor: cambian base, puertos y nombres de proceso.

## Instalar un cliente nuevo

```bash
EMPRESA_RAZON_SOCIAL="Ferretería El Llano SAS" \
EMPRESA_NIT=901234567 EMPRESA_DV=8 \
ADMIN_EMAIL=admin@elllano.com \
INSTANCIA=elllano API_PORT=4210 WEB_PORT=4201 \
scripts/instalar-produccion.sh
```

El script:

1. Verifica requisitos y la conexión a Postgres.
2. Crea la base (se niega a instalar sobre una base con tablas salvo `REINSTALAR=si`).
3. Aplica las migraciones y **verifica que el esquema resultante coincide exactamente
   con `schema.prisma`** — si no coincide, aborta.
4. Siembra lo fundacional: permisos y roles, unidades de medida, impuestos de IVA,
   lista de precios por defecto, configuración de empresa y el administrador
   (con contraseña fuerte generada, que se muestra **una sola vez**).
5. Genera secretos (`openssl rand -hex 48`) y escribe la configuración de pm2.

Luego: compilar, `pm2 start ecosystem.<instancia>.config.js && pm2 save`.

Es **idempotente**: volver a correrlo no pisa la contraseña del administrador ni
duplica nada.

## Primer ingreso del operador

El sistema lo obliga, en este orden:

1. **Cambiar la contraseña** provisional (la conocía quien instaló).
2. **Activar el segundo factor** (TOTP con Google Authenticator, Authy o similar).

Hasta completar ambos pasos, la API responde 403 a todo lo que no sea `/auth/*`.

## Lo que carga el operador (son datos del cliente)

1. **Resolución de numeración DIAN** — Facturación › Resoluciones. **Sin esto no se
   puede emitir ninguna factura.** Hace falta una por tipo de documento que se vaya
   a emitir (factura, nota crédito, nota débito).
2. Sedes/bodegas, cajas y su fondo base.
3. Usuarios (cajeros con su caja asignada).
4. Catálogo: categorías, unidades, productos con precio y stock inicial.
5. Listas de precio por perfil, si aplica.

> El instalador deja creado un producto de **servicio** (`SERV-MO`, «Mano de obra
> de taller»): es contra el que se factura la mano de obra al cobrar una orden de
> servicio, y por eso no es un dato de demo. Si el taller cobra varios conceptos
> (visita, instalación, domicilio), se crean más productos marcados como
> servicio en Inventario › Productos; el precio se pone en cada orden.

## Credenciales de servicios externos

WhatsApp, correo y Sentry se activan **sin tocar código**: son credenciales en el
archivo de secretos de la instancia.

El instalador ya deja las variables escritas y vacías en `.env.<instancia>`. Para
activarlas, rellenarlas y recargar:

```bash
nano .env.<instancia>          # KAPSO_API_KEY, RESEND_API_KEY, SENTRY_DSN…
pm2 delete ferreteria-<instancia>-api
pm2 start ecosystem.<instancia>.config.js --only ferreteria-<instancia>-api
```

Una clave vacía deja su integración **inerte**: el envío se simula (queda en el
log, la respuesta trae `simulado: true`) y Sentry no se inicializa. No se rompe
nada por dejarlo así — es el estado normal hasta que el cliente tenga las cuentas.

El detalle de cada variable, y de dónde se saca, está en `.env.secretos.example`.

> ⚠️ Las credenciales **no** van en el `.env` de la raíz: pm2 no lee archivos
> `.env` y la API corre con `cwd=apps/api`, así que nunca llegarían al proceso.

## Pendiente fuera del instalador

- **Adaptador DIAN real**: `FE_ADAPTER=mock` emite documentos *simulados*. No se
  puede facturar legalmente hasta enchufar el proveedor tecnológico (Alegra,
  Siigo y Factus son todos PT válidos: es un adaptador contra el mismo puerto).
- **Dominio + HTTPS real** (hoy TLS autofirmado por IP). Configuración lista y
  pasos exactos en [`deploy/README-dominio-https.md`](../deploy/README-dominio-https.md);
  requiere `sudo` y un registro DNS.
- **Destino del backup off-site cifrado** (ver `README-backups.md`).
