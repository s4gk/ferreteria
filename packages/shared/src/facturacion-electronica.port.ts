/**
 * Puerto de Facturación Electrónica (DIAN Colombia).
 *
 * Abstrae al Proveedor Tecnológico (PT) autorizado detrás de un contrato estable.
 * Implementaciones:
 *   - MockAdapter: genera CUFE/estado simulados (desarrollo y pruebas).
 *   - PtAdapter:   integra con el PT real (Factus / The Factory HKA / Carvajal...).
 *
 * El adaptador activo se resuelve por configuración (FE_ADAPTER) sin reescritura.
 */

export type TipoDocumentoFe = 'FACTURA_VENTA' | 'NOTA_CREDITO' | 'NOTA_DEBITO' | 'DOCUMENTO_SOPORTE';

export interface LineaFe {
  descripcion: string;
  cantidad: string; // Decimal serializado
  precioUnitario: string;
  descuento: string;
  baseGravable: string;
  impuestos: Array<{ tipo: string; tarifa: string; valor: string }>;
}

export interface DocumentoFeInput {
  tipo: TipoDocumentoFe;
  prefijo: string;
  numero: number;
  emisor: { nit: string; razonSocial: string };
  receptor: { documento: string; nombre: string; email?: string };
  lineas: LineaFe[];
  subtotal: string;
  impuestoTotal: string;
  total: string;
  /** Para notas crédito/débito: referencia al documento original (CUFE). */
  documentoReferencia?: { cufe: string; prefijo: string; numero: number };
  /** Emisión en contingencia (se legaliza al restablecerse el servicio). */
  esContingencia?: boolean;
}

export interface DocumentoFeResultado {
  exito: boolean;
  cufe?: string;
  xmlUrl?: string;
  pdfUrl?: string;
  estado: 'ACEPTADO' | 'RECHAZADO' | 'PENDIENTE' | 'CONTINGENCIA';
  mensaje?: string;
  respuestaCruda?: unknown;
}

export interface EstadoConsultaResultado {
  cufe: string;
  estado: 'ACEPTADO' | 'RECHAZADO' | 'PENDIENTE';
  mensaje?: string;
}

export interface FacturacionElectronicaPort {
  /** Emite/transmite un documento electrónico a la DIAN (vía PT). */
  emitir(documento: DocumentoFeInput): Promise<DocumentoFeResultado>;

  /** Consulta el estado de un documento ya transmitido (por CUFE). */
  consultarEstado(cufe: string): Promise<EstadoConsultaResultado>;

  /** Legaliza un documento emitido en contingencia. */
  legalizarContingencia(documento: DocumentoFeInput): Promise<DocumentoFeResultado>;
}

/** Token de inyección de NestJS para el puerto. */
export const FACTURACION_ELECTRONICA_PORT = Symbol('FACTURACION_ELECTRONICA_PORT');
