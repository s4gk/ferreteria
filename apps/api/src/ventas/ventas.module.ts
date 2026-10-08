import { Module } from '@nestjs/common';
import { FacturacionModule } from '../facturacion/facturacion.module';
import { InventarioModule } from '../inventario/inventario.module';
import { NotificacionesModule } from '../notificaciones/notificaciones.module';
import { PromocionesModule } from '../promociones/promociones.module';
import { ImpuestosService } from './impuestos.service';
import { NumeracionService } from './numeracion.service';
import { RetencionesModule } from './retenciones.module';
import { VentasController } from './ventas.controller';
import { VentasService } from './ventas.service';
import { DevolucionesController } from './devoluciones.controller';
import { DevolucionesService } from './devoluciones.service';

/**
 * Módulo de Ventas / POS. Compone el kardex (InventarioModule) y la facturación
 * electrónica (FacturacionModule) para registrar la venta de mostrador como factura.
 */
@Module({
  imports: [InventarioModule, FacturacionModule, NotificacionesModule, PromocionesModule, RetencionesModule],
  controllers: [VentasController, DevolucionesController],
  providers: [VentasService, ImpuestosService, NumeracionService, DevolucionesService],
  exports: [VentasService],
})
export class VentasModule {}
