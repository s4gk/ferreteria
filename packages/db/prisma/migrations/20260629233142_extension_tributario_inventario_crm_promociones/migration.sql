-- CreateEnum
CREATE TYPE "ClasificacionIva" AS ENUM ('GRAVADO_19', 'GRAVADO_5', 'EXENTO', 'EXCLUIDO');

-- CreateEnum
CREATE TYPE "EstadoTomaFisica" AS ENUM ('BORRADOR', 'EN_CONTEO', 'CONCILIADA', 'POSTEADA', 'ANULADA');

-- CreateEnum
CREATE TYPE "CausalMerma" AS ENUM ('ROTURA', 'VENCIMIENTO', 'HURTO', 'DETERIORO', 'OTRO');

-- CreateEnum
CREATE TYPE "EstadoDevolucionProveedor" AS ENUM ('BORRADOR', 'CONFIRMADA', 'ANULADA');

-- CreateEnum
CREATE TYPE "EstadoEventoContable" AS ENUM ('PENDIENTE', 'EXPORTADO', 'ERROR', 'IGNORADO');

-- CreateEnum
CREATE TYPE "EstadoCampana" AS ENUM ('BORRADOR', 'PROGRAMADA', 'ENVIANDO', 'COMPLETADA', 'CANCELADA');

-- CreateEnum
CREATE TYPE "TipoPromocion" AS ENUM ('VOLUMEN', 'PRONTO_PAGO', 'NXM', 'DESCUENTO');

-- CreateEnum
CREATE TYPE "EstadoApartado" AS ENUM ('ABIERTO', 'COMPLETADO', 'VENCIDO', 'ANULADO');

-- AlterEnum
ALTER TYPE "TipoImpuesto" ADD VALUE 'AUTORRETENCION';

-- AlterTable
ALTER TABLE "configuracion_empresa" ADD COLUMN     "actividad_ciiu" TEXT,
ADD COLUMN     "bascula_activa" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "bascula_divisor_peso" INTEGER NOT NULL DEFAULT 1000,
ADD COLUMN     "bascula_prefijo" TEXT NOT NULL DEFAULT '20',
ADD COLUMN     "contable_adapter" TEXT NOT NULL DEFAULT 'ninguno',
ADD COLUMN     "contable_api_key_enc" TEXT,
ADD COLUMN     "contable_base_url" TEXT,
ADD COLUMN     "es_autorretenedor" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "municipio_principal" TEXT;

-- AlterTable
ALTER TABLE "documento_fiscal" ADD COLUMN     "devolucion_proveedor_id" TEXT;

-- AlterTable
ALTER TABLE "factura" ADD COLUMN     "retencion_total" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "impuesto" ADD COLUMN     "codigo_dian" TEXT;

-- AlterTable
ALTER TABLE "producto" ADD COLUMN     "clasificacion_iva" "ClasificacionIva" NOT NULL DEFAULT 'GRAVADO_19',
ADD COLUMN     "inc_aplica" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "inc_impuesto_id" TEXT,
ADD COLUMN     "iva_impuesto_id" TEXT,
ADD COLUMN     "pesable" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "tercero" ADD COLUMN     "actividad_ciiu" TEXT,
ADD COLUMN     "autorretenedor" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "gran_contribuyente" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "regimen" TEXT,
ADD COLUMN     "segmento_id" TEXT;

-- CreateTable
CREATE TABLE "uvt" (
    "id" TEXT NOT NULL,
    "anio" INTEGER NOT NULL,
    "valor" DECIMAL(18,2) NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "uvt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tarifa_ica" (
    "id" TEXT NOT NULL,
    "municipio" TEXT NOT NULL,
    "actividad_ciiu" TEXT NOT NULL,
    "descripcion" TEXT,
    "tarifa_x_mil" DECIMAL(7,4) NOT NULL,
    "activa" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "tarifa_ica_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concepto_retencion" (
    "id" TEXT NOT NULL,
    "tipo" "TipoImpuesto" NOT NULL,
    "nombre" TEXT NOT NULL,
    "codigo_dian" TEXT,
    "tarifa" DECIMAL(7,4) NOT NULL,
    "base_uvt" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "cuenta_puc" TEXT,
    "activo" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "concepto_retencion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "factura_retencion" (
    "id" TEXT NOT NULL,
    "factura_id" TEXT NOT NULL,
    "concepto_id" TEXT NOT NULL,
    "base" DECIMAL(18,2) NOT NULL,
    "tarifa" DECIMAL(7,4) NOT NULL,
    "valor" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "factura_retencion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "codigo_barras_producto" (
    "id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "udm_id" TEXT,
    "codigo" TEXT NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "codigo_barras_producto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "toma_fisica" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "estado" "EstadoTomaFisica" NOT NULL DEFAULT 'BORRADOR',
    "nota" TEXT,
    "posteada_en" TIMESTAMP(3),
    "usuario_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "toma_fisica_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "toma_fisica_linea" (
    "id" TEXT NOT NULL,
    "toma_fisica_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "cantidad_sistema" DECIMAL(18,4) NOT NULL,
    "cantidad_contada" DECIMAL(18,4),
    "diferencia" DECIMAL(18,4),
    "ajuste_movimiento_id" TEXT,

    CONSTRAINT "toma_fisica_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merma" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "causal" "CausalMerma" NOT NULL,
    "nota" TEXT,
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "usuario_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merma_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merma_linea" (
    "id" TEXT NOT NULL,
    "merma_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "lote_id" TEXT,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "costo_unitario" DECIMAL(18,4) NOT NULL,
    "movimiento_id" TEXT,

    CONSTRAINT "merma_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devolucion_proveedor" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "proveedor_id" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "orden_compra_id" TEXT,
    "estado" "EstadoDevolucionProveedor" NOT NULL DEFAULT 'BORRADOR',
    "motivo" TEXT,
    "total" DECIMAL(18,2) NOT NULL,
    "usuario_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "devolucion_proveedor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devolucion_proveedor_linea" (
    "id" TEXT NOT NULL,
    "devolucion_proveedor_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "lote_id" TEXT,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "costo_unitario" DECIMAL(18,4) NOT NULL,
    "movimiento_id" TEXT,

    CONSTRAINT "devolucion_proveedor_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evento_contable" (
    "id" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "ref_tipo" TEXT NOT NULL,
    "ref_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "estado" "EstadoEventoContable" NOT NULL DEFAULT 'PENDIENTE',
    "adapter" TEXT,
    "externo_id" TEXT,
    "mensaje_error" TEXT,
    "exportado_en" TIMESTAMP(3),
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evento_contable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mapeo_cuenta_contable" (
    "id" TEXT NOT NULL,
    "concepto" TEXT NOT NULL,
    "cuenta_puc" TEXT NOT NULL,
    "descripcion" TEXT,

    CONSTRAINT "mapeo_cuenta_contable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "segmento_cliente" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "descripcion" TEXT,
    "criterio" JSONB,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "segmento_cliente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campana" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "canal" TEXT NOT NULL DEFAULT 'whatsapp',
    "estado" "EstadoCampana" NOT NULL DEFAULT 'BORRADOR',
    "mensaje" TEXT NOT NULL,
    "segmento_id" TEXT,
    "programada_para" TIMESTAMP(3),
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campana_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campana_envio" (
    "id" TEXT NOT NULL,
    "campana_id" TEXT NOT NULL,
    "tercero_id" TEXT NOT NULL,
    "estado" TEXT NOT NULL DEFAULT 'pendiente',
    "enviado_en" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "campana_envio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promocion" (
    "id" TEXT NOT NULL,
    "nombre" TEXT NOT NULL,
    "tipo" "TipoPromocion" NOT NULL,
    "cantidad_minima" DECIMAL(18,4),
    "cantidad_paga" DECIMAL(18,4),
    "porcentaje" DECIMAL(7,4),
    "dias_pronto_pago" INTEGER,
    "vigente_desde" TIMESTAMP(3) NOT NULL,
    "vigente_hasta" TIMESTAMP(3) NOT NULL,
    "activa" BOOLEAN NOT NULL DEFAULT true,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promocion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promocion_producto" (
    "id" TEXT NOT NULL,
    "promocion_id" TEXT NOT NULL,
    "producto_id" TEXT,
    "categoria_id" TEXT,

    CONSTRAINT "promocion_producto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apartado" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "tercero_id" TEXT NOT NULL,
    "bodega_id" TEXT NOT NULL,
    "estado" "EstadoApartado" NOT NULL DEFAULT 'ABIERTO',
    "total" DECIMAL(18,2) NOT NULL,
    "abonado" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "saldo" DECIMAL(18,2) NOT NULL,
    "vence_en" TIMESTAMP(3),
    "factura_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizado_en" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apartado_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apartado_linea" (
    "id" TEXT NOT NULL,
    "apartado_id" TEXT NOT NULL,
    "producto_id" TEXT NOT NULL,
    "udm_id" TEXT NOT NULL,
    "cantidad" DECIMAL(18,4) NOT NULL,
    "cantidad_base" DECIMAL(18,4) NOT NULL,
    "precio_unitario" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "apartado_linea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apartado_abono" (
    "id" TEXT NOT NULL,
    "apartado_id" TEXT NOT NULL,
    "monto" DECIMAL(18,2) NOT NULL,
    "metodo" "MetodoPago" NOT NULL,
    "referencia" TEXT,
    "turno_caja_id" TEXT,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "apartado_abono_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uvt_anio_key" ON "uvt"("anio");

-- CreateIndex
CREATE UNIQUE INDEX "tarifa_ica_municipio_actividad_ciiu_key" ON "tarifa_ica"("municipio", "actividad_ciiu");

-- CreateIndex
CREATE UNIQUE INDEX "codigo_barras_producto_codigo_key" ON "codigo_barras_producto"("codigo");

-- CreateIndex
CREATE INDEX "codigo_barras_producto_codigo_idx" ON "codigo_barras_producto"("codigo");

-- CreateIndex
CREATE UNIQUE INDEX "toma_fisica_numero_key" ON "toma_fisica"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "toma_fisica_linea_toma_fisica_id_producto_id_key" ON "toma_fisica_linea"("toma_fisica_id", "producto_id");

-- CreateIndex
CREATE UNIQUE INDEX "merma_numero_key" ON "merma"("numero");

-- CreateIndex
CREATE INDEX "merma_causal_idx" ON "merma"("causal");

-- CreateIndex
CREATE UNIQUE INDEX "devolucion_proveedor_numero_key" ON "devolucion_proveedor"("numero");

-- CreateIndex
CREATE INDEX "evento_contable_estado_idx" ON "evento_contable"("estado");

-- CreateIndex
CREATE INDEX "evento_contable_ref_tipo_ref_id_idx" ON "evento_contable"("ref_tipo", "ref_id");

-- CreateIndex
CREATE UNIQUE INDEX "mapeo_cuenta_contable_concepto_key" ON "mapeo_cuenta_contable"("concepto");

-- CreateIndex
CREATE UNIQUE INDEX "segmento_cliente_nombre_key" ON "segmento_cliente"("nombre");

-- CreateIndex
CREATE UNIQUE INDEX "apartado_numero_key" ON "apartado"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "apartado_factura_id_key" ON "apartado"("factura_id");

-- CreateIndex
CREATE UNIQUE INDEX "documento_fiscal_devolucion_proveedor_id_key" ON "documento_fiscal"("devolucion_proveedor_id");

-- AddForeignKey
ALTER TABLE "tercero" ADD CONSTRAINT "tercero_segmento_id_fkey" FOREIGN KEY ("segmento_id") REFERENCES "segmento_cliente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "producto" ADD CONSTRAINT "producto_iva_impuesto_id_fkey" FOREIGN KEY ("iva_impuesto_id") REFERENCES "impuesto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "producto" ADD CONSTRAINT "producto_inc_impuesto_id_fkey" FOREIGN KEY ("inc_impuesto_id") REFERENCES "impuesto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documento_fiscal" ADD CONSTRAINT "documento_fiscal_devolucion_proveedor_id_fkey" FOREIGN KEY ("devolucion_proveedor_id") REFERENCES "devolucion_proveedor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura_retencion" ADD CONSTRAINT "factura_retencion_factura_id_fkey" FOREIGN KEY ("factura_id") REFERENCES "factura"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "factura_retencion" ADD CONSTRAINT "factura_retencion_concepto_id_fkey" FOREIGN KEY ("concepto_id") REFERENCES "concepto_retencion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "codigo_barras_producto" ADD CONSTRAINT "codigo_barras_producto_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "codigo_barras_producto" ADD CONSTRAINT "codigo_barras_producto_udm_id_fkey" FOREIGN KEY ("udm_id") REFERENCES "unidad_medida"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "toma_fisica" ADD CONSTRAINT "toma_fisica_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "toma_fisica_linea" ADD CONSTRAINT "toma_fisica_linea_toma_fisica_id_fkey" FOREIGN KEY ("toma_fisica_id") REFERENCES "toma_fisica"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "toma_fisica_linea" ADD CONSTRAINT "toma_fisica_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merma" ADD CONSTRAINT "merma_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merma_linea" ADD CONSTRAINT "merma_linea_merma_id_fkey" FOREIGN KEY ("merma_id") REFERENCES "merma"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merma_linea" ADD CONSTRAINT "merma_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion_proveedor" ADD CONSTRAINT "devolucion_proveedor_proveedor_id_fkey" FOREIGN KEY ("proveedor_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion_proveedor" ADD CONSTRAINT "devolucion_proveedor_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion_proveedor" ADD CONSTRAINT "devolucion_proveedor_orden_compra_id_fkey" FOREIGN KEY ("orden_compra_id") REFERENCES "orden_compra"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion_proveedor_linea" ADD CONSTRAINT "devolucion_proveedor_linea_devolucion_proveedor_id_fkey" FOREIGN KEY ("devolucion_proveedor_id") REFERENCES "devolucion_proveedor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion_proveedor_linea" ADD CONSTRAINT "devolucion_proveedor_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campana_envio" ADD CONSTRAINT "campana_envio_campana_id_fkey" FOREIGN KEY ("campana_id") REFERENCES "campana"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campana_envio" ADD CONSTRAINT "campana_envio_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promocion_producto" ADD CONSTRAINT "promocion_producto_promocion_id_fkey" FOREIGN KEY ("promocion_id") REFERENCES "promocion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promocion_producto" ADD CONSTRAINT "promocion_producto_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promocion_producto" ADD CONSTRAINT "promocion_producto_categoria_id_fkey" FOREIGN KEY ("categoria_id") REFERENCES "categoria"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartado" ADD CONSTRAINT "apartado_tercero_id_fkey" FOREIGN KEY ("tercero_id") REFERENCES "tercero"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartado" ADD CONSTRAINT "apartado_bodega_id_fkey" FOREIGN KEY ("bodega_id") REFERENCES "bodega"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartado" ADD CONSTRAINT "apartado_factura_id_fkey" FOREIGN KEY ("factura_id") REFERENCES "factura"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartado_linea" ADD CONSTRAINT "apartado_linea_apartado_id_fkey" FOREIGN KEY ("apartado_id") REFERENCES "apartado"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartado_linea" ADD CONSTRAINT "apartado_linea_producto_id_fkey" FOREIGN KEY ("producto_id") REFERENCES "producto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartado_abono" ADD CONSTRAINT "apartado_abono_apartado_id_fkey" FOREIGN KEY ("apartado_id") REFERENCES "apartado"("id") ON DELETE CASCADE ON UPDATE CASCADE;

