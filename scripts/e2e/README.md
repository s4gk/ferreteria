# Pruebas E2E contra la API viva

Los tests unitarios (`apps/api`, `npx jest`) prueban la lógica con mocks. Estos
scripts prueban el sistema **de verdad**: API arriba, base de datos real, dinero
moviéndose. Son los que hay que correr antes de dar por buena una entrega.

No tienen dependencias: solo Python 3 de la librería estándar.

```bash
# Todo de una (es lo que hay que correr antes de una entrega):
python3 scripts/e2e/correr-todo.py

# O una prueba suelta:
cd scripts/e2e
python3 test_cartera_caja.py           # recaudo de cartera, sangrías y arqueo
python3 test_devolucion_arqueo.py      # devolución en efectivo sale del arqueo
python3 test_idempotencia_anulacion.py # doble cobro, anulación, RBAC, DIAN, reportes
python3 test_lotes_series.py           # FEFO, saldo por lote derivado, series y garantía
python3 test_servicios.py              # taller: estados, repuestos del kardex, garantías
python3 test_traza_y_taller.py         # compra con lote/serie, devolución de serie, cobro del taller
python3 test_conciliacion.py           # extracto bancario, sugerencias y cruce
python3 test_paginas.py                # smoke autenticado del frontend (Next :4101)
```

Ojo con dos trampas al escribir pruebas nuevas (ambas ya costaron un falso
positivo): un reembolso en **EFECTIVO** exige turno de caja abierto, así que si
la prueba no abre uno hay que devolver por transferencia; y comprobar solo el
efecto (un saldo, un estado) sin mirar el **código de estado** puede dar por
buena una operación que en realidad falló por otra razón.

## `correr-todo.py`

Además de encadenar las pruebas, hace dos cosas que ninguna hace por su cuenta:

- **Cierra los turnos de caja colgados** antes de empezar (un turno abierto de
  una corrida anterior hacía fallar varias pruebas con "ya tienes un turno
  abierto" — ruido, no hallazgos). Se puede saltar con `SIN_LIMPIAR=1`.
- **Comprueba los invariantes directamente en la base**: que el saldo de cada
  producto sea la suma de sus movimientos, que el saldo de cartera derivado
  coincida con las cuentas por cobrar, que ninguna factura reciente tenga pagos
  por encima de su total, que no haya documentos aceptados sin CUFE y que no
  queden líneas de factura huérfanas.

Sale con el número de fallos, así que sirve tal cual en CI.

## Simulacro de restauración

`scripts/drill-restauracion.sh` toma el último backup, lo restaura en una base
temporal, comprueba que los datos cuadran (incluido el invariante del kardex) y
la borra. Lo dispara pm2 el día 1 de cada mes; el resultado queda en
`estado-drill.json` y **se ve en el panel de Salud del sistema**: si el
simulacro falla, el chequeo de copias de seguridad pasa a alerta aunque el
archivo exista.

Cada script imprime ✔/✘ por comprobación y sale con el número de fallos, así que
sirven en un `&&` o en CI.

## Antes de correrlos

- API en `http://127.0.0.1:4110/api` (`pm2 start ecosystem.config.js --only ferreteria-api`).
- Usuario demo `admin@ferreteria.local` / `admin1234`.
- **Sin turnos de caja abiertos**: varios tests abren uno y un turno colgado de
  una corrida anterior los hace fallar con "Ya tienes un turno abierto".

  ```bash
  PGPASSWORD=ferreteria psql -h 127.0.0.1 -p 5433 -U ferreteria -d ferreteria \
    -c "UPDATE turno_caja SET estado='CERRADO', cerrado_en=now() WHERE estado='ABIERTO';"
  ```

- **El login está limitado a 10 intentos/minuto** (defensa contra fuerza bruta,
  `@Throttle` solo en `/auth/login`). Como cada prueba corre en su propio
  proceso, si todas se autenticaran la propia batería se tumbaría con un 429.
  Por eso `api.py` **comparte el token** entre procesos vía
  `$TMPDIR/ferreteria-e2e-token.json` y solo vuelve a autenticarse si el
  guardado dejó de servir.

  Si aun así aparece `login limitado (429)`, no es un fallo del sistema: espera
  un minuto. Para forzar una autenticación nueva, borra ese archivo.

- **Los montos de una prueba deben ser únicos en cada corrida.** Las ventas
  quedan en la base para siempre, así que una prueba que use montos fijos deja
  cobros idénticos pendientes y, en la siguiente corrida, la conciliación
  automática —correctamente— se niega a adivinar cuál es cuál. `test_conciliacion.py`
  deriva sus montos del reloj por esta razón.

## Chequeos de integridad de datos

Invariantes que deben dar **0** en cualquier momento:

```sql
-- El kardex es append-only: el saldo tiene que ser la suma de sus movimientos.
-- (`cantidad` ya viene con signo; las salidas son negativas.)
SELECT count(*) FROM saldo_inventario s
JOIN LATERAL (SELECT COALESCE(SUM(m.cantidad),0) suma FROM movimiento_inventario m
              WHERE m.producto_id=s.producto_id AND m.bodega_id=s.bodega_id) x ON true
WHERE abs(s.cantidad - x.suma) > 0.0001;

-- Nadie puede deber un valor negativo.
SELECT count(*) FROM cuenta_por_cobrar WHERE saldo < 0;
SELECT count(*) FROM tercero WHERE saldo_cartera < 0;
```

El saldo de cartera por cliente se verifica además desde la app:
`GET /cartera/verificar` (y `POST /cartera/verificar/corregir` para cuadrarlo).

## Prueba de carga del POS

`carga_pos.py` responde dos preguntas que las pruebas funcionales no pueden:
si el buscador en vivo agota el límite de peticiones, y si el kardex aguanta
ventas concurrentes del **mismo** producto sin descuadrarse.

```bash
python3 scripts/e2e/carga_pos.py --busquedas 300 --ventas 30
```

No entra en `correr-todo.py`: tarda y genera ventas reales. Se corre a mano
cuando se toca el POS, el kardex o la numeración.

### Lo que encontró (2026-08-01)

Con 60 ventas simultáneas, **15 morían con HTTP 500**: `Transaction already
closed`. La causa era el timeout por omisión de Prisma (5 s). Cada venta toma
el número de la resolución DIAN dentro de su transacción, y esa fila obliga a
que las ventas se serialicen; en una ráfaga la cola desbordaba el plazo.

El inventario nunca se corrompió —el invariante del kardex se mantuvo en todas
las corridas— pero la venta se perdía y la cajera veía un error. Se corrigió
subiendo `maxWait`/`timeout` en `PrismaService` y ampliando el pool de
conexiones, para que la ráfaga **se encole en vez de reventar**.

Medido después del arreglo: **150 ventas simultáneas, 150 registradas, ~11
ventas/s**, stock exacto y kardex cuadrado. Las búsquedas van a ~110/s con p95
de 107 ms y sin tocar el límite de 600/min.

## Después de correr la batería: limpiar la demo

Las pruebas siembran productos, cajas y categorías con nombres de prueba
(`E2E-*`, "Repuesto 812534", "QA editada"). Es necesario —probar de verdad
contra la API viva exige crear datos de verdad— pero deja el catálogo feo para
enseñarlo a un cliente. Antes de una demostración:

    scripts/limpiar-demo.sh --simular   # ver qué haría
    scripts/limpiar-demo.sh             # aplicar

Desactiva (no borra) todo lo que tenga historia, porque borrarlo rompería el
invariante `saldo == suma de movimientos` y dejaría facturas sin producto.

Para reponer un catálogo creíble después:

    python3 scripts/demo/cargar-catalogo.py

que usa el MISMO endpoint de importación que la pantalla, así que si eso
funciona el cargue masivo del cliente también.
