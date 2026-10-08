import { Module } from '@nestjs/common';
import { SaludController } from './salud.controller';
import { SaludService } from './salud.service';
import { RetencionesModule } from '../ventas/retenciones.module';

/**
 * Panel de salud para administración. AuditoriaService llega por el módulo
 * global de auditoría; Prisma por el módulo global de Prisma.
 */
@Module({
  imports: [RetencionesModule],
  controllers: [SaludController],
  providers: [SaludService],
})
export class SaludModule {}
