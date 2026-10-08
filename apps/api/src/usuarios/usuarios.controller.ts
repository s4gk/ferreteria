import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { ActualizarUsuarioDto, CrearUsuarioDto } from './dto/usuarios.dto';
import { UsuariosService } from './usuarios.service';

@ApiTags('usuarios')
@ApiBearerAuth()
@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly usuarios: UsuariosService) {}

  @Get()
  @RequierePermisos('usuarios.administrar')
  listar() {
    return this.usuarios.listar();
  }

  @Get('roles')
  @RequierePermisos('usuarios.administrar')
  roles() {
    return this.usuarios.listarRoles();
  }

  @Post()
  @RequierePermisos('usuarios.administrar')
  crear(@Body() dto: CrearUsuarioDto) {
    return this.usuarios.crear(dto);
  }

  @Patch(':id')
  @RequierePermisos('usuarios.administrar')
  actualizar(@Param('id') id: string, @Body() dto: ActualizarUsuarioDto) {
    return this.usuarios.actualizar(id, dto);
  }
}
