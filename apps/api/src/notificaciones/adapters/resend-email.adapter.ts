import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MensajeSalida, NotificacionPort, ResultadoEnvio } from '../notificacion.port';

/**
 * Correo vía API HTTP de Resend (https://resend.com) — sin dependencias, con
 * `fetch` nativo. Requiere env: RESEND_API_KEY y EMAIL_FROM (remitente verificado).
 * Se activa con EMAIL_ADAPTER=resend.
 */
@Injectable()
export class ResendEmailAdapter implements NotificacionPort {
  private readonly logger = new Logger(ResendEmailAdapter.name);
  constructor(private readonly config: ConfigService) {}

  async enviar(m: MensajeSalida): Promise<ResultadoEnvio> {
    const apiKey = this.config.get<string>('RESEND_API_KEY');
    const from = this.config.get<string>('EMAIL_FROM');
    if (!apiKey || !from) {
      throw new Error('Falta RESEND_API_KEY o EMAIL_FROM para enviar correo');
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [m.destino],
        subject: m.asunto ?? 'Su factura electrónica',
        text: m.cuerpo,
      }),
    });
    if (!res.ok) {
      const detalle = await res.text();
      this.logger.error(`Resend falló (${res.status}): ${detalle.slice(0, 200)}`);
      throw new Error(`Resend respondió ${res.status}`);
    }
    return { ok: true, simulado: false, proveedor: 'resend', destino: m.destino };
  }
}
