import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { CajasService } from './cajas.service';
import {
  AbrirTurnoDto,
  ActualizarCajaDto,
  CerrarTurnoDto,
  CrearCajaDto,
  CrearSangriaDto,
} from './dto/cajas.dto';

@ApiTags('cajas')
@ApiBearerAuth()
@Controller('cajas')
export class CajasController {
  constructor(private readonly cajas: CajasService) {}

  @Get()
  @RequierePermisos('cajas.operar')
  listar(@Query('incluirInactivas') incluirInactivas?: string) {
    return this.cajas.listarCajas(incluirInactivas === '1' || incluirInactivas === 'true');
  }

  @Post()
  @RequierePermisos('usuarios.administrar')
  crear(@Body() dto: CrearCajaDto) {
    return this.cajas.crearCaja(dto);
  }

  @Patch(':id')
  @RequierePermisos('usuarios.administrar')
  actualizar(@Param('id') id: string, @Body() dto: ActualizarCajaDto) {
    return this.cajas.actualizarCaja(id, dto);
  }

  @Delete(':id')
  @RequierePermisos('usuarios.administrar')
  eliminar(@Param('id') id: string) {
    return this.cajas.eliminarCaja(id);
  }

  @Get('turno-actual')
  @RequierePermisos('cajas.operar')
  turnoActual(@CurrentUser() user: UsuarioActual) {
    return this.cajas.turnoActual(user.id);
  }

  @Get('asignada')
  @RequierePermisos('cajas.operar')
  asignada(@CurrentUser() user: UsuarioActual) {
    return this.cajas.cajaAsignada(user.id);
  }

  @Post('turnos/abrir')
  @RequierePermisos('cajas.operar')
  abrir(@Body() dto: AbrirTurnoDto, @CurrentUser() user: UsuarioActual) {
    return this.cajas.abrirTurno(dto, user.id);
  }

  @Post('turnos/:id/cerrar')
  @RequierePermisos('cajas.operar')
  cerrar(
    @Param('id') id: string,
    @Body() dto: CerrarTurnoDto,
    @CurrentUser() user: UsuarioActual,
  ) {
    return this.cajas.cerrarTurno(id, dto, user.id, user.roles.includes('ADMIN'));
  }

  @Get('turnos/:id/efectivo')
  @RequierePermisos('cajas.operar')
  efectivo(@Param('id') id: string) {
    return this.cajas.efectivoDisponible(id);
  }

  @Get('turnos/:id/sangrias')
  @RequierePermisos('cajas.operar')
  sangrias(@Param('id') id: string) {
    return this.cajas.sangriasDeTurno(id);
  }

  @Post('turnos/:id/sangrias')
  @RequierePermisos('cajas.operar')
  crearSangria(
    @Param('id') id: string,
    @Body() dto: CrearSangriaDto,
    @CurrentUser() user: UsuarioActual,
  ) {
    return this.cajas.crearSangria(id, dto, user.id, user.roles.includes('ADMIN'));
  }
}
