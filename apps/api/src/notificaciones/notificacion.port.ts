/**
 * Puerto de NOTIFICACIONES (envío de la factura al cliente).
 *
 * Abstrae el canal real detrás de un contrato estable, igual que el puerto DIAN.
 * Implementaciones:
 *   - MockAdapter:       registra el envío (log) y responde `simulado: true`.
 *   - ResendEmailAdapter: correo vía API HTTP de Resend (EMAIL_ADAPTER=resend).
 *   - MetaWhatsappAdapter: WhatsApp Cloud API de Meta (WHATSAPP_ADAPTER=meta).
 *
 * El adaptador activo se resuelve por env (EMAIL_ADAPTER / WHATSAPP_ADAPTER)
 * sin reescribir código: cuando lleguen las credenciales, es un flip de config.
 */

export interface MensajeSalida {
  canal: 'email' | 'whatsapp';
  destino: string; // correo o teléfono (E.164 sin +, p.ej. 573001234567)
  asunto?: string; // solo correo
  cuerpo: string; // texto plano
}

export interface ResultadoEnvio {
  ok: boolean;
  /** true = no se envió de verdad (adaptador mock, faltan credenciales). */
  simulado: boolean;
  proveedor: string;
  destino: string;
  mensaje?: string;
}

export interface NotificacionPort {
  enviar(m: MensajeSalida): Promise<ResultadoEnvio>;
}

export const NOTIFICACION_EMAIL = 'NOTIFICACION_EMAIL';
export const NOTIFICACION_WHATSAPP = 'NOTIFICACION_WHATSAPP';
