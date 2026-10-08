#!/usr/bin/env bash
#
# Deja la base de demostración presentable antes de enseñarla a un cliente.
#
# La batería E2E siembra productos, cajas y categorías con nombres de prueba
# ("Repuesto 812534", "Sellador de prueba 725190", "QA editada"). Son necesarios
# para probar de verdad contra la API viva, pero un prospecto que abre el
# catálogo ve basura y saca sus conclusiones.
#
# Criterio: se DESACTIVA, no se borra. Esos productos ya tienen movimientos de
# kardex y líneas de factura colgando; borrarlos rompería el invariante
# "saldo == suma de movimientos" y dejaría facturas sin producto. Desactivar los
# saca del POS y del catálogo sin tocar la historia. Solo se borra lo que no
# tiene ningún rastro (categorías vacías y productos sin un solo movimiento).
#
# Es idempotente: correrlo dos veces no cambia nada la segunda vez.
#
#   scripts/limpiar-demo.sh            # aplica
#   scripts/limpiar-demo.sh --simular  # solo dice qué haría
set -euo pipefail

DB_URL="${DB_URL:-postgresql://ferreteria:ferreteria@127.0.0.1:5433/ferreteria}"
SIMULAR=0
FIN=COMMIT
if [[ "${1:-}" == "--simular" ]]; then SIMULAR=1; FIN=ROLLBACK; fi

# Un producto es "de prueba" por su SKU (los tests usan prefijos propios) o por
# un nombre que ningún catálogo real tendría.
PATRON_SKU="^(E2E-|IMP-TEST|QA-)"
PATRON_NOMBRE="(de prueba|^Repuesto [0-9]{6}|^Equipo de prueba|prueba automatizada)"

psql "$DB_URL" -v ON_ERROR_STOP=1 <<SQL
\\set QUIET on
BEGIN;

CREATE TEMP TABLE sospechosos AS
  SELECT p.id, p.sku, p.nombre, p.activo,
         (SELECT count(*) FROM movimiento_inventario m WHERE m.producto_id = p.id) movs,
         (SELECT count(*) FROM factura_linea fl WHERE fl.producto_id = p.id) ventas
  FROM producto p
  WHERE p.sku ~ '$PATRON_SKU' OR p.nombre ~* '$PATRON_NOMBRE';

\\echo '── Productos de prueba encontrados ──'
SELECT count(*) FILTER (WHERE activo) AS activos,
       count(*) FILTER (WHERE NOT activo) AS ya_inactivos,
       count(*) FILTER (WHERE movs = 0 AND ventas = 0) AS sin_rastro
FROM sospechosos;

-- 1) Los que tienen historia: se desactivan (salen del POS y del catálogo).
UPDATE producto SET activo = false
WHERE id IN (SELECT id FROM sospechosos WHERE movs > 0 OR ventas > 0);

-- 2) Los que no dejaron rastro: se borran de verdad, con sus unidades.
DELETE FROM producto_udm WHERE producto_id IN
  (SELECT id FROM sospechosos WHERE movs = 0 AND ventas = 0);
DELETE FROM saldo_inventario WHERE producto_id IN
  (SELECT id FROM sospechosos WHERE movs = 0 AND ventas = 0);
DELETE FROM producto WHERE id IN
  (SELECT id FROM sospechosos WHERE movs = 0 AND ventas = 0);

-- 3) Duplicados exactos de nombre: se conserva el que tiene más historia.
--    (Aparecieron probando el alta de productos a mano.)
UPDATE producto SET activo = false
WHERE id IN (
  SELECT p.id FROM producto p
  JOIN (
    SELECT nombre FROM producto WHERE activo GROUP BY nombre HAVING count(*) > 1
  ) d ON d.nombre = p.nombre
  WHERE p.activo
    AND p.id <> (
      SELECT p2.id FROM producto p2
      WHERE p2.nombre = p.nombre AND p2.activo
      ORDER BY (SELECT count(*) FROM movimiento_inventario m WHERE m.producto_id = p2.id) DESC,
               p2.creado_en ASC
      LIMIT 1
    )
);

-- 4) Cajas de prueba sin turnos: se borran; con turnos, se dan de baja.
DELETE FROM caja c
WHERE c.nombre ~* '^(QA|Caja de prueba)'
  AND NOT EXISTS (SELECT 1 FROM turno_caja t WHERE t.caja_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM usuario u WHERE u.caja_asignada_id = c.id);
UPDATE caja SET activa = false WHERE nombre ~* '^(QA|Caja de prueba)';

-- 5) Categorías de prueba o vacías que dejaron los tests.
DELETE FROM categoria c
WHERE (c.nombre ~* '(test|qa|prueba)')
  AND NOT EXISTS (SELECT 1 FROM producto p WHERE p.categoria_id = c.id)
  AND NOT EXISTS (SELECT 1 FROM categoria h WHERE h.padre_id = c.id);

\\echo '── Estado final ──'
SELECT count(*) FILTER (WHERE activo) AS productos_activos,
       count(*) FILTER (WHERE NOT activo) AS descontinuados
FROM producto;

-- En modo simulación se deshace todo: se ve el informe sin tocar nada.
$FIN;
SQL

if [[ $SIMULAR -eq 1 ]]; then
  echo "Simulación: no se aplicó nada."
else
  echo "Demo limpia. Los productos de prueba quedaron como descontinuados (no salen en el POS)."
fi
