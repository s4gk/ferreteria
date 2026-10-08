import { Module } from '@nestjs/common';
import { FacturacionModule } from '../facturacion/facturacion.module';
import { InventarioModule } from '../inventario/inventario.module';
import { NumeracionService } from '../ventas/numeracion.service';
import { ComprasController } from './compras.controller';
import { ComprasService } from './compras.service';
import { DevolucionProveedorService } from './devolucion-proveedor.service';

@Module({
  imports: [InventarioModule, FacturacionModule],
  controllers: [ComprasController],
  providers: [ComprasService, DevolucionProveedorService, NumeracionService],
  exports: [ComprasService],
})
export class ComprasModule {}
