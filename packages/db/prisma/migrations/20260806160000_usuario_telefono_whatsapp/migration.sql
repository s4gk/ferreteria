-- Teléfono de WhatsApp del usuario (E.164 sin '+'), para que el bot sepa quién
-- le escribe y herede sus permisos RBAC. Nullable: casi ningún usuario lo tiene.
ALTER TABLE "usuario" ADD COLUMN "telefono_whatsapp" TEXT;

-- Único: un número no puede resolver a dos usuarios distintos (el bot tendría
-- que elegir permisos, y elegiría mal).
CREATE UNIQUE INDEX "usuario_telefono_whatsapp_key" ON "usuario"("telefono_whatsapp");
