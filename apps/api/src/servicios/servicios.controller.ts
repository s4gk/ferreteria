import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { EstadoGarantia, EstadoOrdenServicio } from '@ferreteria/db';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequiereAlgunPermiso, RequierePermisos } from '../common/decorators/permissions.decorator';
import {
  ActualizarGarantiaDto,
  ActualizarOrdenServicioDto,
  AgregarManoObraDto,
  AgregarMaterialDto,
  AnularOrdenDto,
  CrearGarantiaDto,
  CrearOrdenServicioDto,
} from './dto/servicios.dto';
import { ServiciosService } from './servicios.service';

/**
 * ⚠️ Las rutas de garantías van ANTES que `:id`, si no Nest resuelve
 * "garantias" como el id de una orden.
 */
@ApiTags('servicios')
@ApiBearerAuth()
@Controller('servicios')
@RequierePermisos('servicios.gestionar')
export class ServiciosController {
  constructor(private readonly servicios: ServiciosService) {}

  // ── Garantías / RMA ──

  @Get('garantias')
  listarGarantias(@Query('estado') estado?: EstadoGarantia) {
    return this.servicios.listarGarantias(estado);
  }

  @Post('garantias')
  crearGarantia(@Body() dto: CrearGarantiaDto) {
    return this.servicios.crearGarantia(dto);
  }

  @Patch('garantias/:id')
  actualizarGarantia(@Param('id') id: string, @Body() dto: ActualizarGarantiaDto) {
    return this.servicios.actualizarGarantia(id, dto);
  }

  // ── Órdenes de servicio ──

  @Get()
  listar(@Query('estado') estado?: EstadoOrdenServicio, @Query('q') q?: string) {
    return this.servicios.listar({ estado, q });
  }

  @Post()
  crear(@Body() dto: CrearOrdenServicioDto) {
    return this.servicios.crear(dto);
  }

  @Get(':id')
  obtener(@Param('id') id: string) {
    return this.servicios.obtener(id);
  }

  /**
   * Propuesta de cobro para el POS. La consulta el cajero, que no gestiona el
   * taller: se releva el permiso del controlador y basta con cualquiera de los
   * dos (el `@RequierePermisos()` vacío anula el de la clase para esta ruta).
   */
  @Get(':id/cobro')
  @RequierePermisos()
  @RequiereAlgunPermiso('servicios.gestionar', 'pos.vender')
  cobro(@Param('id') id: string) {
    return this.servicios.cobro(id);
  }

  @Patch(':id')
  actualizar(@Param('id') id: string, @Body() dto: ActualizarOrdenServicioDto) {
    return this.servicios.actualizar(id, dto);
  }

  @Post(':id/anular')
  anular(@Param('id') id: string, @Body() dto: AnularOrdenDto, @CurrentUser() user: UsuarioActual) {
    return this.servicios.anular(id, dto, user.id);
  }

  @Post(':id/materiales')
  agregarMaterial(@Param('id') id: string, @Body() dto: AgregarMaterialDto, @CurrentUser() user: UsuarioActual) {
    return this.servicios.agregarMaterial(id, dto, user.id);
  }

  @Delete(':id/materiales/:materialId')
  quitarMaterial(
    @Param('id') id: string,
    @Param('materialId') materialId: string,
    @CurrentUser() user: UsuarioActual,
  ) {
    return this.servicios.quitarMaterial(id, materialId, user.id);
  }

  @Post(':id/mano-obra')
  agregarManoObra(@Param('id') id: string, @Body() dto: AgregarManoObraDto) {
    return this.servicios.agregarManoObra(id, dto);
  }

  @Delete(':id/mano-obra/:manoObraId')
  quitarManoObra(@Param('id') id: string, @Param('manoObraId') manoObraId: string) {
    return this.servicios.quitarManoObra(id, manoObraId);
  }
}
