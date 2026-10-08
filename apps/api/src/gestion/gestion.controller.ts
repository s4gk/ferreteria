import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  RequiereAlgunPermiso,
  RequierePermisos,
} from '../common/decorators/permissions.decorator';
import {
  ActualizarResolucionDto,
  CrearEmpleadoDto,
  CrearResolucionDto,
  ActualizarTerceroDto,
  CrearTerceroDto,
} from './gestion.dto';
import { GestionService } from './gestion.service';

@ApiTags('gestion')
@ApiBearerAuth()
@Controller('gestion')
export class GestionController {
  constructor(private readonly gestion: GestionService) {}

  // El maestro de terceros lo consultan el POS (clientes), cartera (cobro) y
  // compras (proveedores); cada uno por un motivo distinto.
  @Get('terceros')
  @RequiereAlgunPermiso('pos.vender', 'cartera.gestionar', 'compras.gestionar')
  terceros(@Query('rol') rol?: string, @Query('q') q?: string) {
    return this.gestion.terceros(rol, q);
  }

  @Post('terceros')
  @RequierePermisos('cartera.gestionar')
  crearTercero(@Body() dto: CrearTerceroDto) {
    return this.gestion.crearTercero(dto);
  }

  @Patch('terceros/:id')
  @RequierePermisos('cartera.gestionar')
  actualizarTercero(@Param('id') id: string, @Body() dto: ActualizarTerceroDto) {
    return this.gestion.actualizarTercero(id, dto);
  }

  @Get('empleados')
  @RequierePermisos('empleados.gestionar')
  empleados() {
    return this.gestion.empleados();
  }

  @Post('empleados')
  @RequierePermisos('empleados.gestionar')
  crearEmpleado(@Body() dto: CrearEmpleadoDto) {
    return this.gestion.crearEmpleado(dto);
  }

  @Get('listas-precio')
  @RequiereAlgunPermiso('pos.vender', 'cartera.gestionar')
  listasPrecio() {
    return this.gestion.listasPrecio();
  }

  @Get('listas-precio/:id/precios')
  @RequiereAlgunPermiso('pos.vender', 'cartera.gestionar')
  preciosLista(@Param('id') id: string) {
    return this.gestion.preciosLista(id);
  }

  @Get('ordenes-compra')
  @RequierePermisos('compras.gestionar')
  ordenesCompra() {
    return this.gestion.ordenesCompra();
  }

  // El POS/dashboard necesita ver las facturas que emite; reportes también.
  //
  // `desde`/`hasta`/`limite`/`q` son OPCIONALES: sin ellos responde lo mismo de
  // siempre (las últimas 50). La pantalla de facturas los usa para su selector
  // de período; filtrar en el cliente no serviría, porque lo que se filtraría
  // son las 50 últimas y no el período pedido. `q` existe por lo mismo: en
  // Devoluciones se busca «la factura de este cliente» y esa puede ser de hace
  // meses, o sea que no está entre las últimas que se cargaron.
  @Get('facturas')
  @RequiereAlgunPermiso('pos.vender', 'reportes.leer')
  facturas(
    @Query('desde') desde?: string,
    @Query('hasta') hasta?: string,
    @Query('limite') limite?: string,
    @Query('q') q?: string,
  ) {
    return this.gestion.facturas(desde, hasta, limite, q);
  }

  @Get('turnos-caja')
  @RequierePermisos('cajas.operar')
  turnosCaja() {
    return this.gestion.turnosCaja();
  }

  @Get('sangrias')
  @RequierePermisos('cajas.operar')
  sangrias() {
    return this.gestion.sangrias();
  }

  @Get('resoluciones')
  @RequiereAlgunPermiso('config.administrar', 'pos.vender')
  resoluciones() {
    return this.gestion.resoluciones();
  }

  /** Alta de resolución DIAN: sin esto una instalación nueva no puede facturar. */
  @Post('resoluciones')
  @RequierePermisos('config.administrar')
  crearResolucion(@Body() dto: CrearResolucionDto) {
    return this.gestion.crearResolucion(dto);
  }

  @Patch('resoluciones/:id')
  @RequierePermisos('config.administrar')
  actualizarResolucion(@Param('id') id: string, @Body() dto: ActualizarResolucionDto) {
    return this.gestion.actualizarResolucion(id, dto);
  }

  @Get('cartera')
  @RequierePermisos('cartera.gestionar')
  cartera() {
    return this.gestion.cartera();
  }
}
