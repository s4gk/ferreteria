import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MensajeSalida, NotificacionPort, ResultadoEnvio } from '../notificacion.port';

/**
 * WhatsApp vía KAPSO (https://kapso.ai) — un proxy sobre la WhatsApp Cloud API de
 * Meta. Mismo contrato que Meta, cambia:
 *   - base URL → https://api.kapso.ai/meta/whatsapp
 *   - auth     → header `X-API-Key` (en vez de `Authorization: Bearer`)
 * Envío: POST {base}/{version}/{phoneNumberId}/messages.
 *
 * Se usa el MISMO esquema de variables que en los otros proyectos del usuario
 * (autocars, nexus): KAPSO_API_KEY, KAPSO_PHONE_NUMBER_ID, KAPSO_BASE_URL?,
 * KAPSO_GRAPH_VERSION?. Sin credenciales (o con KAPSO_DRY_RUN=1) responde
 * `simulado: true` sin tocar la red, para poder probar todo el flujo.
 */
@Injectable()
export class KapsoWhatsappAdapter implements NotificacionPort {
  private readonly logger = new Logger(KapsoWhatsappAdapter.name);
  constructor(private readonly config: ConfigService) {}

  private get baseUrl() {
    return (this.config.get<string>('KAPSO_BASE_URL') ?? 'https://api.kapso.ai/meta/whatsapp').replace(/\/+$/, '');
  }
  private get graphVersion() {
    return this.config.get<string>('KAPSO_GRAPH_VERSION') ?? 'v24.0';
  }
  private get apiKey() {
    return this.config.get<string>('KAPSO_API_KEY') ?? '';
  }
  private get phoneNumberId() {
    return this.config.get<string>('KAPSO_PHONE_NUMBER_ID') ?? '';
  }
  private get dryRun() {
    return this.config.get<string>('KAPSO_DRY_RUN') === '1' || !this.apiKey || !this.phoneNumberId;
  }

  async enviar(m: MensajeSalida): Promise<ResultadoEnvio> {
    if (this.dryRun) {
      this.logger.log(`[KAPSO dry-run] whatsapp → ${m.destino}: ${m.cuerpo.slice(0, 80)}…`);
      return {
        ok: true,
        simulado: true,
        proveedor: 'kapso-dryrun',
        destino: m.destino,
        mensaje: 'Configura KAPSO_API_KEY y KAPSO_PHONE_NUMBER_ID para enviar de verdad',
      };
    }

    const url = `${this.baseUrl}/${this.graphVersion}/${this.phoneNumberId}/messages`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': this.apiKey },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: m.destino,
        type: 'text',
        text: { body: m.cuerpo },
      }),
    });
    if (!res.ok) {
      const detalle = await res.text().catch(() => '');
      this.logger.error(`Kapso falló (${res.status}): ${detalle.slice(0, 200)}`);
      throw new Error(`Kapso respondió ${res.status}`);
    }
    const data = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }> };
    const wamid = data.messages?.[0]?.id;
    return { ok: true, simulado: false, proveedor: 'kapso', destino: m.destino, mensaje: wamid };
  }
}
