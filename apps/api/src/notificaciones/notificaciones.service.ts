import { Inject, Injectable } from '@nestjs/common';
import {
  MensajeSalida,
  NOTIFICACION_EMAIL,
  NOTIFICACION_WHATSAPP,
  NotificacionPort,
  ResultadoEnvio,
} from './notificacion.port';

/** Enruta el mensaje al adaptador del canal (correo o WhatsApp). */
@Injectable()
export class NotificacionesService {
  constructor(
    @Inject(NOTIFICACION_EMAIL) private readonly email: NotificacionPort,
    @Inject(NOTIFICACION_WHATSAPP) private readonly whatsapp: NotificacionPort,
  ) {}

  enviar(m: MensajeSalida): Promise<ResultadoEnvio> {
    const port = m.canal === 'email' ? this.email : this.whatsapp;
    return port.enviar(m);
  }
}
