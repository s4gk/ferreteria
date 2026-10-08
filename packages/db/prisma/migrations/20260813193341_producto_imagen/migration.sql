-- DropForeignKey
ALTER TABLE "conocimiento_fragmento" DROP CONSTRAINT "conocimiento_fragmento_documento_id_fkey";

-- AlterTable
ALTER TABLE "producto" ADD COLUMN     "imagen_archivo" TEXT;

-- AddForeignKey
ALTER TABLE "conocimiento_fragmento" ADD CONSTRAINT "conocimiento_fragmento_documento_id_fkey" FOREIGN KEY ("documento_id") REFERENCES "conocimiento_documento"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "conocimiento_fragmento_documento_idx" RENAME TO "conocimiento_fragmento_documento_id_idx";
