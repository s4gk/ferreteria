import { Module } from '@nestjs/common';
import { InventarioModule } from '../inventario/inventario.module';
import { ServiciosController } from './servicios.controller';
import { ServiciosService } from './servicios.service';

/**
 * Taller de servicio técnico. Importa InventarioModule porque los repuestos
 * consumidos en una reparación salen del kardex como cualquier otra salida.
 */
@Module({
  imports: [InventarioModule],
  controllers: [ServiciosController],
  providers: [ServiciosService],
  exports: [ServiciosService],
})
export class ServiciosModule {}
