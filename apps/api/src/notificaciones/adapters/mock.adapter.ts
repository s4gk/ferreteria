import { Injectable, Logger } from '@nestjs/common';
import type { MensajeSalida, NotificacionPort, ResultadoEnvio } from '../notificacion.port';

/**
 * Adaptador MOCK: no envía nada real, solo registra el intento. Es el default
 * hasta que se configuren las credenciales (SMTP/Resend, WhatsApp Business API).
 */
@Injectable()
export class MockNotificacionAdapter implements NotificacionPort {
  private readonly logger = new Logger(MockNotificacionAdapter.name);

  async enviar(m: MensajeSalida): Promise<ResultadoEnvio> {
    this.logger.log(`[MOCK] ${m.canal} → ${m.destino}: ${m.cuerpo.slice(0, 80)}…`);
    return {
      ok: true,
      simulado: true,
      proveedor: 'mock',
      destino: m.destino,
      mensaje: 'Envío simulado (configura las credenciales para enviar de verdad)',
    };
  }
}
