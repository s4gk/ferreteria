import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { CargarExtractoDto, ConciliarDto } from './dto/finanzas.dto';
import { FinanzasService } from './finanzas.service';

@ApiTags('finanzas')
@ApiBearerAuth()
@Controller('finanzas')
@RequierePermisos('finanzas.conciliar')
export class FinanzasController {
  constructor(private readonly finanzas: FinanzasService) {}

  @Get('resumen')
  resumen(@Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    return this.finanzas.resumen(desde, hasta);
  }

  @Get('movimientos')
  movimientos(
    @Query('desde') desde?: string,
    @Query('hasta') hasta?: string,
    @Query('conciliado') conciliado?: string,
    @Query('q') q?: string,
  ) {
    return this.finanzas.listarMovimientos({
      desde,
      hasta,
      q,
      conciliado: conciliado === undefined || conciliado === '' ? undefined : conciliado === 'true' || conciliado === '1',
    });
  }

  @Post('movimientos')
  cargar(@Body() dto: CargarExtractoDto) {
    return this.finanzas.cargarExtracto(dto);
  }

  @Delete('movimientos/:id')
  eliminar(@Param('id') id: string) {
    return this.finanzas.eliminarMovimiento(id);
  }

  /** Cobros y pagos del ERP que todavía no aparecen en el extracto. */
  @Get('pendientes')
  pendientes(@Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    return this.finanzas.pendientesInternos(desde, hasta);
  }

  @Get('sugerencias')
  sugerencias(@Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    return this.finanzas.sugerencias(desde, hasta);
  }

  @Post('conciliar-automatico')
  automatico(@Query('desde') desde?: string, @Query('hasta') hasta?: string) {
    return this.finanzas.conciliarAutomatico(desde, hasta);
  }

  @Post('movimientos/:id/conciliar')
  conciliar(@Param('id') id: string, @Body() dto: ConciliarDto) {
    return this.finanzas.conciliar(id, dto);
  }

  @Post('movimientos/:id/desconciliar')
  desconciliar(@Param('id') id: string) {
    return this.finanzas.desconciliar(id);
  }
}
