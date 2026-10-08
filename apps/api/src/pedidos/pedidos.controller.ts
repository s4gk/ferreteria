import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { CrearPedidoDto } from './dto/pedidos.dto';
import { PedidosService } from './pedidos.service';

@ApiTags('pedidos')
@ApiBearerAuth()
@Controller('pedidos')
export class PedidosController {
  constructor(private readonly pedidos: PedidosService) {}

  @Get()
  @RequierePermisos('pos.vender')
  listar() {
    return this.pedidos.listar();
  }

  @Post()
  @RequierePermisos('pos.vender')
  crear(@Body() dto: CrearPedidoDto) {
    return this.pedidos.crear(dto);
  }

  @Get(':id')
  @RequierePermisos('pos.vender')
  obtener(@Param('id') id: string) {
    return this.pedidos.obtener(id);
  }

  @Post(':id/anular')
  @RequierePermisos('pos.vender')
  anular(@Param('id') id: string) {
    return this.pedidos.anular(id);
  }
}
