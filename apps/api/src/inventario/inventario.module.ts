import { Module } from '@nestjs/common';
import { InventarioController } from './inventario.controller';
import { InventarioService } from './inventario.service';
import { KardexService } from './kardex.service';
import { LotesController } from './lotes.controller';
import { LotesService } from './lotes.service';
import { ImagenesService } from '../common/storage/imagenes.service';

@Module({
  controllers: [InventarioController, LotesController],
  providers: [InventarioService, KardexService, LotesService, ImagenesService],
  exports: [InventarioService, KardexService, LotesService],
})
export class InventarioModule {}
