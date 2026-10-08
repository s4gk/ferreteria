import { Body, Controller, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { P } from '@ferreteria/db';
import { RequiereAlgunPermiso, RequierePermisos } from '../common/decorators/permissions.decorator';
import { CotizacionesService } from './cotizaciones.service';
import { AmpliarValidezDto, CrearCotizacionDto, EnviarCotizacionDto } from './dto/cotizaciones.dto';

@ApiTags('cotizaciones')
@ApiBearerAuth()
@Controller('cotizaciones')
export class CotizacionesController {
  constructor(private readonly cotizaciones: CotizacionesService) {}

  // `desde`/`hasta`/`limite` son opcionales: sin ellos responde lo de siempre.
  @Get()
  @RequierePermisos(P.POS_VENDER)
  listar(
    @Query('desde') desde?: string,
    @Query('hasta') hasta?: string,
    @Query('limite') limite?: string,
  ) {
    return this.cotizaciones.listar(desde, hasta, limite);
  }

  // Vale cualquiera de los dos: `cotizaciones.crear` es el permiso nuevo y
  // acotado (el que lleva quien cotiza sin operar el POS), pero quien ya vendía
  // cotizaba desde el POS y no puede perderlo — el CAJERO tiene `pos.vender` y
  // no el nuevo.
  @Post()
  @RequiereAlgunPermiso(P.COTIZACIONES_CREAR, P.POS_VENDER)
  crear(@Body() dto: CrearCotizacionDto) {
    return this.cotizaciones.crear(dto);
  }

  @Get(':id')
  @RequierePermisos(P.POS_VENDER)
  obtener(@Param('id') id: string) {
    return this.cotizaciones.obtener(id);
  }

  /** Mueve la vigencia de una cotización que todavía está viva. */
  @Patch(':id/validez')
  @RequiereAlgunPermiso(P.COTIZACIONES_CREAR, P.POS_VENDER)
  ampliarValidez(@Param('id') id: string, @Body() dto: AmpliarValidezDto) {
    return this.cotizaciones.ampliarValidez(id, dto.dias);
  }

  /**
   * Anula la cotización.
   *
   * OJO con el permiso: `cotizaciones.crear` NO alcanza, a diferencia de las
   * otras rutas de escritura de aquí. Ese permiso lo lleva el rol CLIENTE —el
   * público que escribe al WhatsApp— y con él cualquiera podría anularle la
   * cotización a otro. Anular es de mostrador para arriba.
   *
   * La auditoría sale sola: el interceptor lee el `/anular` de la ruta.
   */
  @Post(':id/anular')
  @RequiereAlgunPermiso(P.VENTAS_ANULAR, P.POS_VENDER)
  anular(@Param('id') id: string) {
    return this.cotizaciones.anular(id);
  }

  /** Manda el resumen al cliente. El PDF no viaja: el puerto es de texto. */
  @Post(':id/enviar')
  @RequiereAlgunPermiso(P.COTIZACIONES_CREAR, P.POS_VENDER)
  enviar(@Param('id') id: string, @Body() dto: EnviarCotizacionDto) {
    return this.cotizaciones.enviar(id, dto.canal, dto.destino);
  }

  /** Descarga el PDF. Es el MISMO documento que se manda por WhatsApp. */
  @Get(':id/pdf')
  @RequierePermisos(P.POS_VENDER)
  async descargarPdf(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const { archivo, nombre } = await this.cotizaciones.pdf(id);
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', `inline; filename="${nombre}"`);
    res.setHeader('content-length', archivo.length);
    res.end(archivo);
  }
}
