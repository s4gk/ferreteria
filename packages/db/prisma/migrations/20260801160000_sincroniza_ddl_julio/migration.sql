-- Sincroniza en el historial de migraciones todo el DDL que durante julio de 2026
-- se aplicó directo por psql sobre la base de desarrollo y nunca quedó versionado.
-- Sin esta migración, un `prisma migrate deploy` sobre una base vacía producía un
-- esquema incompleto y la API no arrancaba (instalación limpia imposible).
--
-- Cubre: precio de venta en producto, fondo base de caja, caja asignada al usuario,
-- adquiriente ocasional en factura, reembolso de devolución ligado al turno,
-- backoff de reintento DIAN, tabla de idempotencia de ventas y los movimientos
-- de inventario de apartados.

-- AlterEnum
-- Los dos valores se agregan en la misma migración; PostgreSQL 12+ lo permite
-- dentro de una transacción siempre que no se usen en ella (no se usan).
ALTER TYPE "TipoMovimiento" ADD VALUE 'RESERVA_APARTADO';
ALTER TYPE "TipoMovimiento" ADD VALUE 'LIBERACION_APARTADO';

-- AlterTable
ALTER TABLE "caja" ADD COLUMN     "fondo_base" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "devolucion" ADD COLUMN     "metodo_reembolso" "MetodoPago",
ADD COLUMN     "monto_reembolso" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "turno_caja_id" TEXT;

-- AlterTable
ALTER TABLE "documento_fiscal" ADD COLUMN     "intentos" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "proximo_intento_en" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "factura" ADD COLUMN     "adquirente_documento" TEXT,
ADD COLUMN     "adquirente_email" TEXT,
ADD COLUMN     "adquirente_nombre" TEXT,
ADD COLUMN     "adquirente_tipo_doc" TEXT;

-- AlterTable
ALTER TABLE "producto" ADD COLUMN     "precio_venta" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "usuario" ADD COLUMN     "caja_asignada_id" TEXT;

-- CreateTable
CREATE TABLE "clave_idempotencia" (
    "clave" TEXT NOT NULL,
    "recurso" TEXT NOT NULL,
    "ref_id" TEXT NOT NULL,
    "creado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clave_idempotencia_pkey" PRIMARY KEY ("clave")
);

-- CreateIndex
CREATE INDEX "clave_idempotencia_creado_en_idx" ON "clave_idempotencia"("creado_en");

-- CreateIndex
CREATE INDEX "documento_fiscal_estado_proximo_intento_en_idx" ON "documento_fiscal"("estado", "proximo_intento_en");

-- AddForeignKey
ALTER TABLE "usuario" ADD CONSTRAINT "usuario_caja_asignada_id_fkey" FOREIGN KEY ("caja_asignada_id") REFERENCES "caja"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "devolucion" ADD CONSTRAINT "devolucion_turno_caja_id_fkey" FOREIGN KEY ("turno_caja_id") REFERENCES "turno_caja"("id") ON DELETE SET NULL ON UPDATE CASCADE;
