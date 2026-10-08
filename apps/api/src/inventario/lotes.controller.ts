import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { EstadoSerie } from '@ferreteria/db';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { CrearLoteDto, CrearSeriesDto, DarDeBajaSerieDto, EntradaLoteDto } from './dto/lotes.dto';
import { LotesService } from './lotes.service';

/**
 * Lotes y series. Va en un controlador aparte del de inventario (que ya pasa de
 * 240 líneas) pero comparte el prefijo `/inventario`, porque para quien consume
 * la API es el mismo módulo.
 *
 * ⚠️ Orden de las rutas: las literales (`lotes/alertas`) van ANTES que las
 * paramétricas (`lotes/:id`), si no Nest resuelve "alertas" como un id.
 */
@ApiTags('inventario')
@ApiBearerAuth()
@Controller('inventario')
export class LotesController {
  constructor(private readonly lotes: LotesService) {}

  // ── Lotes ──

  @Get('lotes')
  @RequierePermisos('inventario.leer')
  listarLotes(
    @Query('productoId') productoId?: string,
    @Query('bodegaId') bodegaId?: string,
    @Query('q') q?: string,
    @Query('soloConSaldo') soloConSaldo?: string,
  ) {
    return this.lotes.listarLotes({
      productoId,
      bodegaId,
      q,
      soloConSaldo: soloConSaldo === '1' || soloConSaldo === 'true',
    });
  }

  @Get('lotes/alertas')
  @RequierePermisos('inventario.leer')
  alertas(@Query('dias') dias?: string) {
    const n = Number(dias);
    return this.lotes.alertasVencimiento(Number.isFinite(n) && n > 0 ? n : 30);
  }

  @Get('lotes/disponibles')
  @RequierePermisos('inventario.leer')
  disponibles(@Query('productoId') productoId: string, @Query('bodegaId') bodegaId: string) {
    return this.lotes.lotesDisponibles(productoId, bodegaId);
  }

  @Get('lotes/:id')
  @RequierePermisos('inventario.leer')
  detalleLote(@Param('id') id: string) {
    return this.lotes.detalleLote(id);
  }

  @Post('lotes')
  @RequierePermisos('inventario.escribir')
  crearLote(@Body() dto: CrearLoteDto) {
    return this.lotes.crearLote(dto);
  }

  @Post('lotes/:id/entradas')
  @RequierePermisos('inventario.escribir')
  entradaLote(@Param('id') id: string, @Body() dto: EntradaLoteDto, @CurrentUser() user: UsuarioActual) {
    return this.lotes.entradaLote(id, dto, user.id);
  }

  // ── Series ──

  @Get('series')
  @RequierePermisos('inventario.leer')
  listarSeries(
    @Query('productoId') productoId?: string,
    @Query('estado') estado?: EstadoSerie,
    @Query('q') q?: string,
  ) {
    return this.lotes.listarSeries({ productoId, estado, q });
  }

  @Get('series/:idONumero')
  @RequierePermisos('inventario.leer')
  detalleSerie(@Param('idONumero') idONumero: string) {
    return this.lotes.detalleSerie(idONumero);
  }

  @Post('series')
  @RequierePermisos('inventario.escribir')
  crearSeries(@Body() dto: CrearSeriesDto, @CurrentUser() user: UsuarioActual) {
    return this.lotes.crearSeries(dto, user.id);
  }

  @Post('series/:id/baja')
  @RequierePermisos('inventario.escribir')
  darDeBaja(@Param('id') id: string, @Body() dto: DarDeBajaSerieDto, @CurrentUser() user: UsuarioActual) {
    return this.lotes.darDeBaja(id, dto, user.id);
  }
}
