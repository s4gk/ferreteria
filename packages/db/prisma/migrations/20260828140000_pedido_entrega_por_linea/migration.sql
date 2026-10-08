-- Entrega de encargos línea por línea.
--
-- Hasta ahora el POS marcaba el pedido COMPLETADO de golpe y nunca escribía
-- `cantidad_entregada`, así que los pedidos ya entregados quedaron con cero.
-- La pantalla de pedidos calcula lo pendiente con ese campo: sin este arreglo,
-- un encargo cerrado hace meses aparecería reclamando existencias que ya
-- salieron por la puerta.
--
-- No hay cambio de esquema: es una reparación de datos.
UPDATE "pedido_linea"
SET "cantidad_entregada" = "cantidad"
WHERE "pedido_id" IN (SELECT "id" FROM "pedido" WHERE "estado" = 'COMPLETADO');
