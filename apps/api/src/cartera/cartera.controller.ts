import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { CarteraService } from './cartera.service';
import { CrearReciboDto } from './dto/cartera.dto';

@ApiTags('cartera')
@ApiBearerAuth()
@Controller('cartera')
export class CarteraController {
  constructor(private readonly cartera: CarteraService) {}

  @Get('cxc')
  @RequierePermisos('cartera.gestionar')
  cxc(@Query('terceroId') terceroId?: string, @Query('incluirPagadas') incluirPagadas?: string) {
    return this.cartera.listarCxc(terceroId, incluirPagadas === 'true');
  }

  @Get('clientes')
  @RequierePermisos('cartera.gestionar')
  clientes() {
    return this.cartera.clientesConSaldo();
  }

  @Post('recibos')
  @RequierePermisos('cartera.gestionar')
  crearRecibo(@Body() dto: CrearReciboDto, @CurrentUser() user: UsuarioActual) {
    return this.cartera.crearRecibo(dto, user.id);
  }

  @Get('recibos')
  @RequierePermisos('cartera.gestionar')
  recibos(@Query('terceroId') terceroId?: string) {
    return this.cartera.listarRecibos(terceroId);
  }

  @Get('recibos/:id')
  @RequierePermisos('cartera.gestionar')
  recibo(@Param('id') id: string) {
    return this.cartera.obtenerRecibo(id);
  }

  /** Compara el saldo de cartera de cada cliente contra sus cuentas reales. */
  @Get('verificar')
  @RequierePermisos('cartera.gestionar')
  verificar() {
    return this.cartera.verificarSaldos(false);
  }

  @Post('verificar/corregir')
  @RequierePermisos('cartera.gestionar')
  corregir() {
    return this.cartera.verificarSaldos(true);
  }

  @Get('estado-cuenta/:terceroId')
  @RequierePermisos('cartera.gestionar')
  estadoCuenta(@Param('terceroId') terceroId: string) {
    return this.cartera.estadoCuenta(terceroId);
  }
}
