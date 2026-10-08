-- Marca al comprador que practica retenciones cuando nos paga.
ALTER TABLE "tercero" ADD COLUMN "agente_retenedor" BOOLEAN NOT NULL DEFAULT false;
