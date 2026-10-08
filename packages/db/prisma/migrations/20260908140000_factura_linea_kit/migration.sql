-- Piezas con las que salió cada KIT en su venta (RF-INV-04). Sin esta foto no
-- se puede devolver un kit: la receta pudo cambiar después de la venta.
CREATE TABLE "factura_linea_kit" (
    "id" TEXT NOT NULL,
    "factura_linea_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "cantidad_base" DECIMAL(18,4) NOT NULL,
    "costo_unitario" DECIMAL(18,4) NOT NULL,
    "lote_id" TEXT,
    CONSTRAINT "factura_linea_kit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "factura_linea_kit_factura_linea_id_idx" ON "factura_linea_kit"("factura_linea_id");

ALTER TABLE "factura_linea_kit" ADD CONSTRAINT "factura_linea_kit_factura_linea_id_fkey"
    FOREIGN KEY ("factura_linea_id") REFERENCES "factura_linea"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "factura_linea_kit" ADD CONSTRAINT "factura_linea_kit_producto_id_fkey"
    FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "factura_linea_kit" ADD CONSTRAINT "factura_linea_kit_lote_id_fkey"
    FOREIGN KEY ("lote_id") REFERENCES "lote"("id") ON DELETE SET NULL ON UPDATE CASCADE;
