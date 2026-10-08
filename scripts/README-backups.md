# Backups y restauración — Ferretería

## Qué hace
- **`backup-db.sh`** — genera un dump comprimido (`pg_dump -Fc`) en
  `~/.local/ferreteria-backups/ferreteria_<fecha>.dump`, lo **verifica** con
  `pg_restore --list`, lo **copia** a un directorio espejo, y **poda** los dumps
  con más de `RETENTION_DAYS` (30 por defecto) **conservando el del día 1 de cada
  mes** como histórico. Cada corrida queda en `backup.log` y su resultado en
  `estado.txt`.
- **`backup-check.sh`** — responde "¿tengo una copia reciente y sana?". Verifica
  antigüedad, tamaño, legibilidad del dump, nº de tablas, copia espejo y el
  resultado de la última corrida. Sale con código **1** si algo está mal.
- **`restore-db.sh`** — restaura un dump. Es **destructivo** (usa
  `--clean --if-exists`), por eso exige `CONFIRM=si`.

### Modo watchdog
`SOLO_SI_HACE_FALTA=1 backup-db.sh` no hace nada si ya hay un backup de menos de
`MAX_AGE_HOURS` (26 por defecto). Corriéndolo **cada hora**, una corrida nocturna
perdida se recupera sola en la siguiente hora.

> Por qué existe: el cron diario venía saltándose días (el servidor va con carga
> alta y las corridas se atrasaban o no ocurrían). Un backup que depende de un
> único disparo a una hora fija no es confiable.

## Programación — pm2 es el planificador principal (2026-08-01)

El cron del sistema **no es confiable en este servidor**: con carga alta se salta
corridas (medido: 6 corridas en 22 días, huecos de hasta 30 h, y el watchdog
horario tampoco disparaba). pm2 sí es confiable aquí — sus procesos llevan
semanas de uptime y `pm2-dev.service` los resucita tras un reboot.

Definido en `ecosystem.config.js`:

| App pm2 | Cuándo | Qué hace |
|---|---|---|
| `ferreteria-backup` | `25 * * * *` | backup en modo watchdog (no hace nada si ya hay uno de <26 h) |
| `ferreteria-backup-check` | `45 8 * * *` | verificación diaria; escribe `estado-check.json` |
| `ferreteria-backup-offsite` | `10 4 * * *` | **solo si hay `BACKUP_PASSPHRASE`** (ver abajo) |

Ambas aparecen como `stopped` en `pm2 list`: es lo correcto para una tarea
programada — pm2 la levanta a su hora y termina.

Se deja **una sola línea de cron como camino redundante** (idempotente: `flock`
+ no hace nada si ya hay backup reciente), a otra hora que la de pm2:

```
55 * * * *  SOLO_SI_HACE_FALTA=1 /home/dev/ferreteria/scripts/backup-db.sh >> ~/.local/ferreteria-backups/cron.log 2>&1
```

Revisar a mano: `scripts/backup-check.sh` · `pm2 list` · `pm2 logs ferreteria-backup`.

### El resultado se ve dentro del ERP
`backup-check.sh` escribe `~/.local/ferreteria-backups/estado-check.json`
(`ok`, `edadHoras`, `problemas[]`), que el **panel de salud** del módulo de
Administración lee y muestra. Un chequeo que solo escribe a un log que nadie
abre no avisa de nada.

> ⚠️ La copia espejo está en el **mismo disco**: protege de un borrado accidental,
> **no** de la pérdida del servidor. Para eso hace falta el off-site de más abajo.

## Restaurar
```bash
# listar backups
ls -1t ~/.local/ferreteria-backups/ferreteria_*.dump

# (recomendado) detener la API para cerrar conexiones activas
pm2 stop ferreteria-api

# restaurar (sobre la BD de desarrollo)
CONFIRM=si scripts/restore-db.sh ~/.local/ferreteria-backups/ferreteria_<fecha>.dump

pm2 start ferreteria-api
```

### Probar un dump sin tocar la BD real (recomendado periódicamente)
```bash
export PGPASSWORD=ferreteria
createdb -h 127.0.0.1 -p 5433 -U ferreteria ferreteria_restore_test
pg_restore --no-owner -h 127.0.0.1 -p 5433 -U ferreteria -d ferreteria_restore_test <dump>
psql -h 127.0.0.1 -p 5433 -U ferreteria -d ferreteria_restore_test -c "select count(*) from producto;"
dropdb -h 127.0.0.1 -p 5433 -U ferreteria ferreteria_restore_test
```

## Parámetros (variables de entorno)
`PGHOST` `PGPORT` `PGUSER` `PGDATABASE` `PGPASSWORD` `BACKUP_DIR` `MIRROR_DIR`
`RETENTION_DAYS` `MAX_AGE_HOURS` `SOLO_SI_HACE_FALTA` `MIN_SIZE_KB`.
Valores por defecto = entorno de revisión local (127.0.0.1:5433, db/usuario `ferreteria`).

## Backup OFF-SITE cifrado (`backup-offsite.sh`)

Un backup solo local no protege contra la pérdida del servidor/disco. Este script
encadena: **dump verificado → cifrado gpg AES-256 → subida a storage remoto**.

```bash
BACKUP_PASSPHRASE="una-frase-larga-y-secreta" \
BACKUP_REMOTE="b2:mi-bucket/ferreteria" \
scripts/backup-offsite.sh
```

- **`BACKUP_PASSPHRASE`** (obligatorio): sin ella no sube nada (nunca off-site en
  claro) — y sin ella el backup es **irrecuperable**, así que guardala aparte
  (gestor de contraseñas), NO en el server.
- **Uploader** (uno de):
  - `rclone` + `BACKUP_REMOTE` — recomendado (soporta Backblaze B2, S3, etc.).
  - `aws` + `BACKUP_S3_URI` (ej. `s3://bucket/ferreteria`).
  - Si no hay ninguno, el `.gpg` queda local y **avisa** que aún no está off-site.

**Restaurar desde un off-site cifrado:**
```bash
gpg -d -o restore.dump ferreteria_<fecha>.dump.gpg   # pide la passphrase
CONFIRM=si scripts/restore-db.sh restore.dump
```

### Estado (2026-08-01): la ruta completa está probada de punta a punta

`rclone v1.75.0` ya está **instalado** en `~/.local/bin/rclone` (sin sudo) y se
verificó el ciclo entero contra un remoto local que simula el bucket:

> dump → cifrado gpg AES-256 → subida por rclone → descarga → descifrado →
> `pg_restore` en una base temporal → **conteos idénticos a la base viva**
> (36 facturas, 16 productos, 92 movimientos) → base temporal eliminada.

Es decir: el código y la mecánica están verificados. Lo único que falta es el
destino real y la frase secreta.

### Falta para activarlo (acción del usuario — cuesta dinero)
1. Crear un bucket en **Backblaze B2** (barato) o **S3** y una API key.
2. `rclone config` → crear el remote real (tipo `b2`/`s3`). rclone ya está instalado.
3. Elegir una `BACKUP_PASSPHRASE` fuerte y **guardarla fuera del servidor**
   (sin ella el backup es irrecuperable — ese es el punto del cifrado).
4. Arrancar la tarea en pm2; se registra sola al detectar la passphrase:
   ```
   export BACKUP_PASSPHRASE='...' BACKUP_REMOTE='b2:mi-bucket/ferreteria'
   pm2 start ecosystem.config.js --only ferreteria-backup-offsite && pm2 save
   ```
