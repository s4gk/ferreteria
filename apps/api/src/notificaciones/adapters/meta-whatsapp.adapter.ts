import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MensajeSalida, NotificacionPort, ResultadoEnvio } from '../notificacion.port';

/**
 * WhatsApp vía Cloud API de Meta — sin dependencias, con `fetch` nativo.
 * Requiere env: WHATSAPP_TOKEN (token permanente) y WHATSAPP_PHONE_ID.
 * Se activa con WHATSAPP_ADAPTER=meta.
 *
 * NOTA: Meta exige que los mensajes iniciados por el negocio usen una PLANTILLA
 * aprobada. Aquí se envía como texto (válido dentro de la ventana de 24h de una
 * conversación abierta por el cliente); para envío proactivo se debe cambiar a
 * `type: 'template'` con la plantilla aprobada.
 */
@Injectable()
export class MetaWhatsappAdapter implements NotificacionPort {
  private readonly logger = new Logger(MetaWhatsappAdapter.name);
  constructor(private readonly config: ConfigService) {}

  async enviar(m: MensajeSalida): Promise<ResultadoEnvio> {
    const token = this.config.get<string>('WHATSAPP_TOKEN');
    const phoneId = this.config.get<string>('WHATSAPP_PHONE_ID');
    if (!token || !phoneId) {
      throw new Error('Falta WHATSAPP_TOKEN o WHATSAPP_PHONE_ID para enviar por WhatsApp');
    }
    const res = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: m.destino,
        type: 'text',
        text: { body: m.cuerpo },
      }),
    });
    if (!res.ok) {
      const detalle = await res.text();
      this.logger.error(`Meta WhatsApp falló (${res.status}): ${detalle.slice(0, 200)}`);
      throw new Error(`WhatsApp API respondió ${res.status}`);
    }
    return { ok: true, simulado: false, proveedor: 'meta', destino: m.destino };
  }
}
