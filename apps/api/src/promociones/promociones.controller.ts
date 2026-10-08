import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import {
  ActualizarPromocionDto,
  AplicarPromocionesDto,
  CrearPromocionDto,
} from './dto/promociones.dto';
import { PromocionesService } from './promociones.service';

@ApiTags('promociones')
@ApiBearerAuth()
@Controller('promociones')
export class PromocionesController {
  constructor(private readonly promociones: PromocionesService) {}

  /** Preview de descuentos para el POS (no persiste). */
  @Post('aplicar')
  @RequierePermisos('pos.vender')
  aplicar(@Body() dto: AplicarPromocionesDto) {
    return this.promociones.aplicar(dto.items, dto.contado ?? true);
  }

  @Get()
  @RequierePermisos('pos.vender')
  listar() {
    return this.promociones.listar();
  }

  @Post()
  @RequierePermisos('promociones.gestionar')
  crear(@Body() dto: CrearPromocionDto) {
    return this.promociones.crear(dto);
  }

  @Patch(':id')
  @RequierePermisos('promociones.gestionar')
  cambiar(@Param('id') id: string, @Body() dto: ActualizarPromocionDto) {
    return this.promociones.cambiarEstado(id, dto.activa ?? true);
  }
}
