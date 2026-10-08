import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { AnularFacturaDto, CrearVentaDto, EnviarFacturaDto } from './dto/crear-venta.dto';
import { VentasService } from './ventas.service';

@ApiTags('ventas')
@ApiBearerAuth()
@Controller('ventas')
export class VentasController {
  constructor(private readonly ventas: VentasService) {}

  /**
   * Registra una venta de mostrador: descuenta stock, factura y transmite a DIAN.
   * Acepta la cabecera `Idempotency-Key`: si el POS reintenta el cobro con la
   * misma clave, devuelve la venta original en vez de duplicarla.
   */
  @Post()
  @RequierePermisos('pos.vender')
  crear(
    @Body() dto: CrearVentaDto,
    @CurrentUser() usuario: UsuarioActual,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.ventas.crearIdempotente(dto, usuario.id, idempotencyKey);
  }

  @Get(':id')
  @RequierePermisos('pos.vender')
  obtener(@Param('id') id: string) {
    return this.ventas.obtener(id);
  }

  /** Representación gráfica (datos para imprimir/enviar la factura). */
  @Get(':id/representacion')
  @RequierePermisos('pos.vender')
  representacion(@Param('id') id: string) {
    return this.ventas.representacion(id);
  }

  /**
   * Anula una factura que nunca quedó en firme ante la DIAN. Si ya fue aceptada,
   * el camino correcto es la nota crédito (devolución), no la anulación.
   */
  @Post(':id/anular')
  @RequierePermisos('ventas.anular')
  anular(
    @Param('id') id: string,
    @Body() dto: AnularFacturaDto,
    @CurrentUser() usuario: UsuarioActual,
  ) {
    return this.ventas.anular(id, dto.motivo, usuario.id);
  }

  /** Envía la factura al cliente por correo o WhatsApp (adaptador según env). */
  @Post(':id/enviar')
  @RequierePermisos('pos.vender')
  enviar(@Param('id') id: string, @Body() dto: EnviarFacturaDto) {
    return this.ventas.enviarFactura(id, dto.canal, dto.destino);
  }
}
