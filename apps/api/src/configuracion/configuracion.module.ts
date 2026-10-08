import { Module } from '@nestjs/common';
import { ConfiguracionController } from './configuracion.controller';
import { ConfiguracionService } from './configuracion.service';
import { RetencionesConfigService } from './retenciones-config.service';
import { RetencionesModule } from '../ventas/retenciones.module';

@Module({
  imports: [RetencionesModule],
  controllers: [ConfiguracionController],
  providers: [ConfiguracionService, RetencionesConfigService],
  exports: [ConfiguracionService],
})
export class ConfiguracionModule {}
