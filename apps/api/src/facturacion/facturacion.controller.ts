import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequiereAlgunPermiso } from '../common/decorators/permissions.decorator';
import { ReintentoDianService } from './reintento-dian.service';

@ApiTags('facturacion')
@ApiBearerAuth()
@Controller('facturacion')
export class FacturacionController {
  constructor(private readonly reintento: ReintentoDianService) {}

  /** Documentos que aún no quedaron en firme ante la DIAN (tablero de contingencia). */
  @Get('pendientes')
  @RequiereAlgunPermiso('config.administrar', 'pos.vender')
  pendientes() {
    return this.reintento.pendientes();
  }

  /** Reintento manual e inmediato (sin esperar al backoff). */
  @Post('pendientes/:id/reintentar')
  @RequiereAlgunPermiso('config.administrar', 'pos.vender')
  reintentar(@Param('id') id: string) {
    return this.reintento.reintentar(id);
  }

  /** Fuerza una pasada completa del reintento automático. */
  @Post('pendientes/reintentar-todo')
  @RequiereAlgunPermiso('config.administrar')
  reintentarTodo() {
    return this.reintento.tick();
  }
}
