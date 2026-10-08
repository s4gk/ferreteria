-- Parte de la retención de la factura que revierte cada nota crédito.
ALTER TABLE "devolucion" ADD COLUMN "retencion_revertida" DECIMAL(18,2) NOT NULL DEFAULT 0;
