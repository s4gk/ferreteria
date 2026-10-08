/**
 * Configuración pm2 del entorno de REVISIÓN / DEMO (single server).
 *
 * ⚠️ Este NO es el entorno de producción. Aquí viven los datos de demostración
 * (usuarios con claves conocidas, productos y facturas de ejemplo) y el
 * endurecimiento está deliberadamente relajado para poder mostrar el sistema:
 * sin 2FA obligatorio y con Swagger disponible.
 *
 * Cada cliente de producción se instala aparte, con su propia base, sus propios
 * secretos y sus propios puertos:
 *
 *     EMPRESA_RAZON_SOCIAL="…" EMPRESA_NIT=… ADMIN_EMAIL=… \
 *     scripts/instalar-produccion.sh
 *
 * …que genera `ecosystem.<instancia>.config.js` + `.env.<instancia>` (secretos,
 * permisos 600, fuera del control de versiones). Las dos configuraciones pueden
 * convivir en el mismo servidor sin pisarse.
 *
 * Procesos: pg (Postgres), api (NestJS), worker (BullMQ), web (Next.js),
 *           tls (socat), backup y backup-check (tareas programadas).
 *
 * Levantar:   pm2 start ecosystem.config.js
 * Estado:     pm2 status
 * Logs:       pm2 logs
 * Detener:    pm2 delete ecosystem.config.js
 */
const path = require('path');
const { leerEnv, sinVacios } = require('./deploy/leer-env');
const ROOT = __dirname;

/**
 * Credenciales de servicios externos: canales de notificación (WhatsApp y
 * correo) y observabilidad (Sentry).
 *
 * Van en `.env.secretos` (fuera del control de versiones) y NO en este archivo.
 * Si no existe, o si una clave viene vacía, cada integración cae sola a modo
 * inerte: los adaptadores registran el envío en el log y responden
 * `simulado: true` sin tocar la red, y Sentry queda en no-op. Activar de verdad
 * = escribir el archivo y recargar pm2; no hay que tocar código.
 *
 * Plantilla: `.env.secretos.example`.
 */
const secretos = leerEnv(path.join(ROOT, '.env.secretos'));
const integraciones = sinVacios({
  // WhatsApp: kapso (default) | meta | mock
  WHATSAPP_ADAPTER: secretos.WHATSAPP_ADAPTER || 'kapso',
  KAPSO_API_KEY: secretos.KAPSO_API_KEY,
  KAPSO_PHONE_NUMBER_ID: secretos.KAPSO_PHONE_NUMBER_ID,
  KAPSO_BASE_URL: secretos.KAPSO_BASE_URL,
  KAPSO_GRAPH_VERSION: secretos.KAPSO_GRAPH_VERSION,
  KAPSO_DRY_RUN: secretos.KAPSO_DRY_RUN,
  WHATSAPP_TOKEN: secretos.WHATSAPP_TOKEN,
  WHATSAPP_PHONE_ID: secretos.WHATSAPP_PHONE_ID,
  // Bot de WhatsApp (webhook entrante + modelo). Sin OPENAI_API_KEY el webhook
  // responde 200 pero no contesta; sin el secreto de firma, en producción se
  // rechaza la entrega, que es lo correcto para una URL pública.
  OPENAI_API_KEY: secretos.OPENAI_API_KEY,
  WHATSAPP_BOT_MODEL: secretos.WHATSAPP_BOT_MODEL,
  WHATSAPP_BOT_INVITADO: secretos.WHATSAPP_BOT_INVITADO,
  // Traspaso a una persona. Sin destinatarios, el agente ni lo ofrece.
  WHATSAPP_TRASPASO_AVISO: secretos.WHATSAPP_TRASPASO_AVISO,
  WHATSAPP_TRASPASO_MIN: secretos.WHATSAPP_TRASPASO_MIN,
  KAPSO_WEBHOOK_SECRET: secretos.KAPSO_WEBHOOK_SECRET,
  // Plantilla aprobada con la que reintentar fuera de la ventana de 24 h.
  WHATSAPP_TEMPLATE_FALLBACK: secretos.WHATSAPP_TEMPLATE_FALLBACK,
  WHATSAPP_TEMPLATE_LANG: secretos.WHATSAPP_TEMPLATE_LANG,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: secretos.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
  // Correo: mock (default) | resend
  EMAIL_ADAPTER: secretos.EMAIL_ADAPTER || 'mock',
  RESEND_API_KEY: secretos.RESEND_API_KEY,
  EMAIL_FROM: secretos.EMAIL_FROM,
  // Observabilidad: sin DSN, instrument.ts es un no-op.
  SENTRY_DSN: secretos.SENTRY_DSN,
  SENTRY_ENV: secretos.SENTRY_ENV,
  SENTRY_RELEASE: secretos.SENTRY_RELEASE,
  SENTRY_TRACES_SAMPLE_RATE: secretos.SENTRY_TRACES_SAMPLE_RATE,
});

// Entorno compartido (valores de revisión; en prod usar gestor de secretos).
const sharedEnv = {
  ...integraciones,
  NODE_ENV: 'production',
  // connection_limit/pool_timeout: en el pico del POS varias ventas compiten
  // por conexión; con el pool por omisión la transacción no llegaba ni a empezar.
  DATABASE_URL:
    'postgresql://ferreteria:ferreteria@127.0.0.1:5433/ferreteria?schema=public&connection_limit=25&pool_timeout=20',
  REDIS_URL: 'redis://127.0.0.1:6379',
  // Secretos fuertes (rotados 2026-07-06). El del access DEBE coincidir con
  // AUTH_SECRET del front (el middleware edge verifica el JWT HS256).
  JWT_SECRET: '83b4a6ca712f222115ad2cd6d278ee08e73f560e90d156cd49fd0d823c92c43ff881f858fd02a20117f61a0f1c52eabd',
  JWT_REFRESH_SECRET: '1a61c818d887ba0ace51e1c2f9fd4571baee446e8fcef315a7964c6832d691794c20a76061c9b5eb9282ee6c9b1e3007',
  // 1h de access; la sesión se mantiene viva con refresh silencioso (rotación).
  JWT_ACCESS_TTL: '3600',
  JWT_REFRESH_TTL: '2592000',
  FE_ADAPTER: 'mock',
  FE_DIAN_AMBIENTE: 'habilitacion',
  // Explícito para que se vea la diferencia con producción (ver el encabezado):
  // en la demo el administrador entra sin segundo factor y Swagger queda a mano.
  EXIGIR_2FA_ADMIN: 'off',
  SWAGGER: 'on',
};

// Backup off-site cifrado: se activa SOLO cuando hay passphrase en el entorno.
// Toda la ruta (cifrado gpg AES-256 → subida por rclone → descifrado → restauración)
// está verificada contra un remoto local simulado; para activarlo de verdad basta:
//   1) rclone config          → crear el remoto real (B2/S3/Drive…)
//   2) exportar BACKUP_PASSPHRASE y BACKUP_REMOTE
//   3) pm2 start ecosystem.config.js --only ferreteria-backup-offsite
// Sin passphrase la app ni se registra: nunca se sube nada sin cifrar.
const offsite = process.env.BACKUP_PASSPHRASE
  ? [
      {
        name: 'ferreteria-backup-offsite',
        script: path.join(ROOT, 'scripts/backup-offsite.sh'),
        interpreter: 'bash',
        autorestart: false,
        cron_restart: '10 4 * * *',
        env: {
          BACKUP_PASSPHRASE: process.env.BACKUP_PASSPHRASE,
          BACKUP_REMOTE: process.env.BACKUP_REMOTE || '',
          BACKUP_S3_URI: process.env.BACKUP_S3_URI || '',
          PATH: `${process.env.HOME}/.local/bin:${process.env.PATH}`,
        },
      },
    ]
  : [];

module.exports = {
  apps: [
    ...offsite,
    {
      // El cluster de la ferretería vive fuera del systemd del sistema (es un
      // cluster de usuario en ~/.local/ferreteria-pg). Antes se arrancaba a mano,
      // así que un reboot dejaba el ERP sin base. Colgado de pm2 arranca solo
      // (pm2-dev.service resucita el dump) y se reinicia si se cae.
      // El puerto y el socket ya vienen de postgresql.conf, no de flags.
      name: 'ferreteria-pg',
      script: '/usr/lib/postgresql/14/bin/postgres',
      args: '-D /home/dev/.local/ferreteria-pg',
      interpreter: 'none',
      // Apagado limpio: SIGINT es "fast shutdown" en postgres. Sin esto pm2
      // manda SIGKILL a los 1.6s y la base queda con recuperación pendiente.
      kill_signal: 'SIGINT',
      kill_timeout: 15000,
      autorestart: true,
      max_restarts: 50,
      restart_delay: 2000,
    },
    {
      name: 'ferreteria-api',
      cwd: path.join(ROOT, 'apps/api'),
      script: 'dist/main.js',
      env: {
        ...sharedEnv,
        SENTRY_SERVICIO: 'api',
        API_PORT: '4110',
        API_CORS_ORIGIN: 'http://89.117.146.226:4100,http://localhost:4100',
      },
      // Tras un reboot pm2 levanta todo a la vez y la API puede ganarle a la
      // base. Con backoff exponencial reintenta hasta que Postgres responde en
      // vez de agotar los 16 reintentos por defecto y quedarse en "errored".
      exp_backoff_restart_delay: 500,
      max_restarts: 50,
    },
    {
      name: 'ferreteria-worker',
      cwd: path.join(ROOT, 'apps/worker'),
      script: 'dist/main.js',
      env: { ...sharedEnv, SENTRY_SERVICIO: 'worker' },
      exp_backoff_restart_delay: 500,
      max_restarts: 50,
    },
    {
      // Frontend clonado del shell de nexus-erp, rebrandeado y cableado al
      // backend de ferretería (sidebar, login, tema ámbar, módulos por fase).
      name: 'ferreteria-web',
      cwd: path.join(ROOT, 'frontend'),
      script: 'node_modules/next/dist/bin/next',
      // Next escucha SOLO en loopback:4101; el acceso público entra por el
      // terminador TLS (socat) en :4100, que reenvía aquí.
      args: 'start -p 4101 -H 127.0.0.1',
      env: {
        NODE_ENV: 'production',
        // API mismo-origen vía rewrite de next.config (proxy a NestJS :4110).
        API_PROXY_TARGET: 'http://127.0.0.1:4110',
        // Debe coincidir con JWT_SECRET del backend (middleware edge verifica el JWT).
        AUTH_SECRET: '83b4a6ca712f222115ad2cd6d278ee08e73f560e90d156cd49fd0d823c92c43ff881f858fd02a20117f61a0f1c52eabd',
        // Sentry del RENDER en servidor y del middleware edge. El del navegador
        // NO va aquí: se incrusta en el bundle al compilar (ver README-sentry).
        SENTRY_DSN: integraciones.SENTRY_DSN,
        SENTRY_ENV: integraciones.SENTRY_ENV,
        SENTRY_RELEASE: integraciones.SENTRY_RELEASE,
        SENTRY_SERVICIO: 'web',
      },
    },
    {
      // Backup horario en modo watchdog (no hace nada si ya hay uno reciente).
      // Vive en pm2 y NO en cron: el cron de este box se salta corridas cuando
      // la carga sube (verificado: 6 corridas en 22 días, huecos de 30h). pm2
      // programa con su propio scheduler y además resucita tras un reboot.
      name: 'ferreteria-backup',
      script: path.join(ROOT, 'scripts/backup-db.sh'),
      interpreter: 'bash',
      autorestart: false, // tarea puntual: corre y termina
      cron_restart: '25 * * * *',
      env: { SOLO_SI_HACE_FALTA: '1' },
    },
    {
      // Verificación diaria del backup (antigüedad, tamaño, legibilidad, espejo).
      // Deja el resultado en estado-check.json, que el panel de salud del ERP lee.
      name: 'ferreteria-backup-check',
      script: path.join(ROOT, 'scripts/backup-check.sh'),
      interpreter: 'bash',
      autorestart: false,
      cron_restart: '45 8 * * *',
    },
    {
      // Rotación diaria de los logs de pm2 (por tamaño, con copytruncate).
      // Sin esto los ficheros crecen sin tope en un disco compartido, y un
      // disco lleno tumba todo lo que corre en el servidor.
      name: 'ferreteria-rotar-logs',
      script: path.join(ROOT, 'scripts/rotar-logs.sh'),
      interpreter: 'bash',
      autorestart: false,
      cron_restart: '30 5 * * *',
    },
    {
      // Simulacro mensual de restauración (día 1 a las 05:10). Un backup que
      // nunca se restauró no es un backup; esto lo prueba de verdad sobre una
      // base temporal y la borra al terminar.
      name: 'ferreteria-drill-restauracion',
      script: path.join(ROOT, 'scripts/drill-restauracion.sh'),
      interpreter: 'bash',
      autorestart: false,
      cron_restart: '10 5 1 * *',
    },
    {
      // Terminador TLS self-signed para acceso por IP cruda sin dominio.
      // Escucha HTTPS en :4100 (puerto ya abierto en el firewall) y reenvía
      // al Next interno en 127.0.0.1:4101. Se accede: https://89.117.146.226:4100
      // Cuando haya dominio, reemplazar esto por nginx + Let's Encrypt.
      // backlog=511: el default de socat es 5. Con 5, la cola de accept se
      // desborda cuando el navegador abre sus 6-10 conexiones en paralelo (y los
      // bots que escanean este puerto ocupan slots). El kernel entonces DESCARTA
      // el SYN en silencio, el navegador reintenta con backoff y la pestaña se
      // queda girando en blanco. Verificado: TcpExtListenOverflows=2346.
      name: 'ferreteria-tls',
      script: '/usr/bin/socat',
      interpreter: 'none',
      args: 'OPENSSL-LISTEN:4100,cert=' + path.join(ROOT, 'deploy/certs/server.pem') + ',verify=0,reuseaddr,backlog=511,fork TCP:127.0.0.1:4101',
    },
    {
      // Túnel de Cloudflare para ENSEÑAR el sistema a un cliente.
      //
      // El terminador TLS de arriba sirve por IP con certificado autofirmado, así
      // que el navegador abre con la pantalla roja de "su conexión no es privada":
      // inservible delante de un cliente. El túnel da una URL https limpia y
      // confiable sin dominio, sin DNS y sin sudo.
      //
      // ⚠️ La URL es EFÍMERA: cambia cada vez que el proceso reinicia. Para verla:
      //     pm2 logs ferreteria-tunnel --lines 50 | grep trycloudflare
      // Cuando haya dominio propio, esto se reemplaza por el vhost de apache
      // (deploy/apache-ferreteria.conf.example) y este proceso se elimina.
      name: 'ferreteria-tunnel',
      script: '/home/dev/bin/cloudflared',
      interpreter: 'none',
      args: 'tunnel --no-autoupdate --url http://127.0.0.1:4101',
      autorestart: true,
      max_restarts: 20,
      exp_backoff_restart_delay: 1000,
    },
  ],
};
