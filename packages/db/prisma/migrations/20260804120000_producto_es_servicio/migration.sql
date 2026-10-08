-- Producto de SERVICIO (mano de obra de taller, instalación, domicilio).
-- Se factura y liquida IVA como cualquier línea, pero no tiene existencias:
-- nunca toca el kardex ni exige lote/serie.
ALTER TABLE "producto" ADD COLUMN     "es_servicio" BOOLEAN NOT NULL DEFAULT false;
