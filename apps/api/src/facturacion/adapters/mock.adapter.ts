import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type {
  DocumentoFeInput,
  DocumentoFeResultado,
  EstadoConsultaResultado,
  FacturacionElectronicaPort,
} from '@ferreteria/shared';

/**
 * Adaptador MOCK de facturación electrónica.
 * Simula la respuesta de la DIAN para desarrollo/pruebas sin tocar el PT real.
 * Genera un CUFE determinístico a partir del contenido del documento.
 */
@Injectable()
export class MockFacturacionAdapter implements FacturacionElectronicaPort {
  private readonly logger = new Logger(MockFacturacionAdapter.name);

  async emitir(documento: DocumentoFeInput): Promise<DocumentoFeResultado> {
    const cufe = this.generarCufe(documento);
    this.logger.log(
      `[MOCK] Emitido ${documento.tipo} ${documento.prefijo}-${documento.numero} → CUFE ${cufe}`,
    );
    return {
      exito: true,
      cufe,
      xmlUrl: `mock://xml/${cufe}.xml`,
      pdfUrl: `mock://pdf/${cufe}.pdf`,
      estado: documento.esContingencia ? 'CONTINGENCIA' : 'ACEPTADO',
      mensaje: documento.esContingencia ? 'Emitido en contingencia (mock)' : 'Documento aceptado (mock)',
    };
  }

  async consultarEstado(cufe: string): Promise<EstadoConsultaResultado> {
    return { cufe, estado: 'ACEPTADO', mensaje: 'Aceptado (mock)' };
  }

  async legalizarContingencia(documento: DocumentoFeInput): Promise<DocumentoFeResultado> {
    const resultado = await this.emitir({ ...documento, esContingencia: false });
    this.logger.log(`[MOCK] Legalizada contingencia ${documento.prefijo}-${documento.numero}`);
    return resultado;
  }

  private generarCufe(documento: DocumentoFeInput): string {
    const payload = [
      documento.prefijo,
      documento.numero,
      documento.emisor.nit,
      documento.receptor.documento,
      documento.total,
      documento.tipo,
    ].join('|');
    return createHash('sha384').update(payload).digest('hex');
  }
}
