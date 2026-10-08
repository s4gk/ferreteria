import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FACTURACION_ELECTRONICA_PORT } from '@ferreteria/shared';
import { MockFacturacionAdapter } from './adapters/mock.adapter';
import { PtFacturacionAdapter } from './adapters/pt.adapter';
import { FacturacionController } from './facturacion.controller';
import { FacturacionService } from './facturacion.service';
import { ReintentoDianService } from './reintento-dian.service';

/**
 * Resuelve el adaptador de facturación electrónica según FE_ADAPTER:
 *   - "mock" → MockFacturacionAdapter (default)
 *   - "pt"   → PtFacturacionAdapter (proveedor real)
 * El resto de la app depende solo del puerto FACTURACION_ELECTRONICA_PORT.
 */
@Module({
  controllers: [FacturacionController],
  providers: [
    MockFacturacionAdapter,
    PtFacturacionAdapter,
    FacturacionService,
    ReintentoDianService,
    {
      provide: FACTURACION_ELECTRONICA_PORT,
      inject: [ConfigService, MockFacturacionAdapter, PtFacturacionAdapter],
      useFactory: (config: ConfigService, mock: MockFacturacionAdapter, pt: PtFacturacionAdapter) =>
        config.get<string>('FE_ADAPTER') === 'pt' ? pt : mock,
    },
  ],
  exports: [FACTURACION_ELECTRONICA_PORT, FacturacionService, ReintentoDianService],
})
export class FacturacionModule {}
