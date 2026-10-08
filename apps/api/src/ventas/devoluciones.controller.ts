import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { CrearDevolucionDto } from './dto/devolucion.dto';
import { DevolucionesService } from './devoluciones.service';

@ApiTags('devoluciones')
@ApiBearerAuth()
@Controller('devoluciones')
export class DevolucionesController {
  constructor(private readonly devoluciones: DevolucionesService) {}

  @Get()
  @RequierePermisos('pos.vender')
  listar() {
    return this.devoluciones.listar();
  }

  @Post()
  @RequierePermisos('pos.vender')
  crear(@Body() dto: CrearDevolucionDto, @CurrentUser() usuario: UsuarioActual) {
    return this.devoluciones.crear(dto, usuario.id);
  }

  @Get(':id')
  @RequierePermisos('pos.vender')
  obtener(@Param('id') id: string) {
    return this.devoluciones.obtener(id);
  }
}
