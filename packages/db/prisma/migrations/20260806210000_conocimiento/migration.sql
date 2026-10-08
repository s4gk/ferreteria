-- Base de conocimiento del agente de WhatsApp.
--
-- Dos tablas y no una porque el documento es la unidad que el negocio entiende
-- (una política, un producto) y el fragmento es la unidad que la búsqueda
-- necesita. La huella del documento permite reindexar solo lo que cambió.
CREATE TABLE "conocimiento_documento" (
  "id"            TEXT PRIMARY KEY,
  "fuente"        TEXT NOT NULL,
  "titulo"        TEXT NOT NULL,
  "hash"          TEXT NOT NULL,
  "metadata"      JSONB,
  "actualizado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "conocimiento_documento_fuente_idx" ON "conocimiento_documento"("fuente");

CREATE TABLE "conocimiento_fragmento" (
  "id"          TEXT PRIMARY KEY,
  "documento_id" TEXT NOT NULL REFERENCES "conocimiento_documento"("id") ON DELETE CASCADE,
  "ordinal"     INTEGER NOT NULL,
  "contenido"   TEXT NOT NULL,
  -- El vector se guarda como arreglo de dobles: no exige la extensión pgvector,
  -- que muchos alojamientos no traen. Hasta unos miles de fragmentos la
  -- similitud se calcula en el proceso en milisegundos.
  "embedding"   DOUBLE PRECISION[] NOT NULL,
  "creado_en"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "conocimiento_fragmento_documento_idx" ON "conocimiento_fragmento"("documento_id");
