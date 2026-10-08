import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  DocumentoFeInput,
  DocumentoFeResultado,
  EstadoConsultaResultado,
  FacturacionElectronicaPort,
} from '@ferreteria/shared';

/**
 * Adaptador del Proveedor Tecnológico (PT) autorizado DIAN.
 *
 * Esqueleto listo para conectar el PT real (Factus / The Factory HKA / Carvajal...).
 * El mapeo a UBL 2.1, firma y cálculo de CUFE los resuelve el PT; aquí solo
 * construimos el request, llamamos a su API y normalizamos la respuesta al puerto.
 *
 * Las credenciales viven en configuracion_empresa / variables de entorno
 * (FE_PT_BASE_URL, FE_PT_API_KEY), nunca quemadas en código.
 */
@Injectable()
export class PtFacturacionAdapter implements FacturacionElectronicaPort {
  private readonly logger = new Logger(PtFacturacionAdapter.name);

  constructor(private readonly config: ConfigService) {}

  async emitir(documento: DocumentoFeInput): Promise<DocumentoFeResultado> {
    const baseUrl = this.config.get<string>('FE_PT_BASE_URL');
    const apiKey = this.config.get<string>('FE_PT_API_KEY');
    if (!baseUrl || !apiKey) {
      throw new ServiceUnavailableException(
        'Proveedor tecnológico DIAN no configurado (FE_PT_BASE_URL / FE_PT_API_KEY)',
      );
    }

    try {
      const res = await fetch(`${baseUrl}/documentos`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(this.mapearRequest(documento)),
      });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        return {
          exito: false,
          estado: 'RECHAZADO',
          mensaje: String(data['message'] ?? `HTTP ${res.status}`),
          respuestaCruda: data,
        };
      }
      return this.mapearRespuesta(data);
    } catch (err) {
      // Falla de red/servicio → el llamador decide pasar a contingencia (RF-POS-07).
      this.logger.error(`Error transmitiendo a PT DIAN: ${(err as Error).message}`);
      throw new ServiceUnavailableException('No fue posible transmitir a la DIAN');
    }
  }

  async consultarEstado(cufe: string): Promise<EstadoConsultaResultado> {
    const baseUrl = this.config.getOrThrow<string>('FE_PT_BASE_URL');
    const apiKey = this.config.getOrThrow<string>('FE_PT_API_KEY');
    const res = await fetch(`${baseUrl}/documentos/${cufe}`, {
      headers: { authorization: `Bearer ${apiKey}` },
    });
    const data = (await res.json()) as Record<string, unknown>;
    return { cufe, estado: (data['estado'] as EstadoConsultaResultado['estado']) ?? 'PENDIENTE' };
  }

  async legalizarContingencia(documento: DocumentoFeInput): Promise<DocumentoFeResultado> {
    return this.emitir({ ...documento, esContingencia: false });
  }

  /** Mapea el documento del dominio al contrato del PT (placeholder genérico). */
  private mapearRequest(documento: DocumentoFeInput): Record<string, unknown> {
    return {
      tipo_documento: documento.tipo,
      prefijo: documento.prefijo,
      numero: documento.numero,
      emisor: documento.emisor,
      receptor: documento.receptor,
      items: documento.lineas,
      totales: {
        subtotal: documento.subtotal,
        impuestos: documento.impuestoTotal,
        total: documento.total,
      },
      documento_referencia: documento.documentoReferencia,
      ambiente: this.config.get('FE_DIAN_AMBIENTE') ?? 'habilitacion',
    };
  }

  private mapearRespuesta(data: Record<string, unknown>): DocumentoFeResultado {
    return {
      exito: true,
      cufe: data['cufe'] as string | undefined,
      xmlUrl: data['xml_url'] as string | undefined,
      pdfUrl: data['pdf_url'] as string | undefined,
      estado: ((data['estado'] as string) ?? 'PENDIENTE') as DocumentoFeResultado['estado'],
      mensaje: data['mensaje'] as string | undefined,
      respuestaCruda: data,
    };
  }
}
