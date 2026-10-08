import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { ComprasService } from './compras.service';
import { DevolucionProveedorService } from './devolucion-proveedor.service';
import { CrearDevolucionProveedorDto, CrearOrdenCompraDto, PagarCxpDto, RecibirDto } from './dto/compras.dto';

@ApiTags('compras')
@ApiBearerAuth()
@Controller('compras')
export class ComprasController {
  constructor(
    private readonly compras: ComprasService,
    private readonly devoluciones: DevolucionProveedorService,
  ) {}

  @Get('ordenes')
  @RequierePermisos('compras.gestionar')
  listarOrdenes() {
    return this.compras.listarOrdenes();
  }

  @Post('ordenes')
  @RequierePermisos('compras.gestionar')
  crearOrden(@Body() dto: CrearOrdenCompraDto) {
    return this.compras.crearOrden(dto);
  }

  @Get('ordenes/:id')
  @RequierePermisos('compras.gestionar')
  obtenerOrden(@Param('id') id: string) {
    return this.compras.obtenerOrden(id);
  }

  /** Recepción parcial/total: postea ENTRADA al kardex y opcionalmente genera CxP. */
  @Post('ordenes/:id/recibir')
  @RequierePermisos('compras.gestionar')
  recibir(@Param('id') id: string, @Body() dto: RecibirDto, @CurrentUser() usuario: UsuarioActual) {
    return this.compras.recibir(id, dto, usuario.id);
  }

  @Get('cxp')
  @RequierePermisos('compras.gestionar')
  listarCxp() {
    return this.compras.listarCxp();
  }

  @Post('cxp/:id/pagar')
  @RequierePermisos('compras.gestionar')
  pagarCxp(@Param('id') id: string, @Body() dto: PagarCxpDto) {
    return this.compras.pagarCxp(id, dto);
  }

  // ── Devoluciones a proveedor (nota débito) ──

  @Get('devoluciones')
  @RequierePermisos('compras.gestionar')
  listarDevoluciones() {
    return this.devoluciones.listar();
  }

  @Post('devoluciones')
  @RequierePermisos('compras.gestionar')
  crearDevolucion(@Body() dto: CrearDevolucionProveedorDto, @CurrentUser() usuario: UsuarioActual) {
    return this.devoluciones.crear(dto, usuario.id);
  }

  @Get('devoluciones/:id')
  @RequierePermisos('compras.gestionar')
  obtenerDevolucion(@Param('id') id: string) {
    return this.devoluciones.obtener(id);
  }
}
