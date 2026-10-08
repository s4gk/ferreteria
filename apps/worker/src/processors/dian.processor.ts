import { Job } from 'bullmq';
import { prisma } from '@ferreteria/db';

interface TransmisionDianJob {
  documentoFiscalId: string;
}

/**
 * Transmisión de documentos a la DIAN (RF-FE-01) de forma asíncrona.
 *
 * El cálculo del payload UBL/CUFE y la llamada al Proveedor Tecnológico viven en
 * la API (puerto FacturacionElectronicaPort). Aquí el worker solo marca el avance
 * del estado y reintenta; si el PT no responde, el documento queda en CONTINGENCIA
 * (RF-POS-07) para legalizarse luego.
 *
 * NOTA: en esta fase el procesador es un esqueleto; la integración real del puerto
 * en el worker se conecta compartiendo el adaptador o llamando a un endpoint interno.
 */
export async function procesarTransmisionDian(job: Job<TransmisionDianJob>): Promise<{ estado: string }> {
  const { documentoFiscalId } = job.data;
  const doc = await prisma.documentoFiscal.findUnique({ where: { id: documentoFiscalId } });
  if (!doc) throw new Error(`Documento fiscal ${documentoFiscalId} no encontrado`);

  // Placeholder: el estado real lo define la respuesta del PT vía la API.
  return { estado: doc.estado };
}
