import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MockNotificacionAdapter } from './adapters/mock.adapter';
import { ResendEmailAdapter } from './adapters/resend-email.adapter';
import { MetaWhatsappAdapter } from './adapters/meta-whatsapp.adapter';
import { KapsoWhatsappAdapter } from './adapters/kapso-whatsapp.adapter';
import { NOTIFICACION_EMAIL, NOTIFICACION_WHATSAPP } from './notificacion.port';
import { NotificacionesService } from './notificaciones.service';

/**
 * Resuelve los adaptadores de notificación por env:
 *   EMAIL_ADAPTER=resend | mock (default)
 *   WHATSAPP_ADAPTER=kapso (default) | meta | mock
 * Kapso queda por defecto y en dry-run hasta que se definan KAPSO_API_KEY y
 * KAPSO_PHONE_NUMBER_ID; ahí envía de verdad sin cambiar nada.
 */
@Module({
  providers: [
    MockNotificacionAdapter,
    ResendEmailAdapter,
    MetaWhatsappAdapter,
    KapsoWhatsappAdapter,
    {
      provide: NOTIFICACION_EMAIL,
      inject: [ConfigService, MockNotificacionAdapter, ResendEmailAdapter],
      useFactory: (config: ConfigService, mock: MockNotificacionAdapter, resend: ResendEmailAdapter) =>
        config.get<string>('EMAIL_ADAPTER') === 'resend' ? resend : mock,
    },
    {
      provide: NOTIFICACION_WHATSAPP,
      inject: [ConfigService, MockNotificacionAdapter, MetaWhatsappAdapter, KapsoWhatsappAdapter],
      useFactory: (
        config: ConfigService,
        mock: MockNotificacionAdapter,
        meta: MetaWhatsappAdapter,
        kapso: KapsoWhatsappAdapter,
      ) => {
        const adaptador = config.get<string>('WHATSAPP_ADAPTER') ?? 'kapso';
        if (adaptador === 'meta') return meta;
        if (adaptador === 'mock') return mock;
        return kapso; // default
      },
    },
    NotificacionesService,
  ],
  exports: [NotificacionesService],
})
export class NotificacionesModule {}
