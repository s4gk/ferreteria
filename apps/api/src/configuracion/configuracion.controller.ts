import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { ConfiguracionService } from './configuracion.service';
import { ActualizarEmpresaDto } from './dto/configuracion.dto';
import { GuardarConceptoRetencionDto, GuardarUvtDto } from './dto/retenciones.dto';
import { RetencionesConfigService } from './retenciones-config.service';

@ApiTags('configuracion')
@ApiBearerAuth()
@Controller('configuracion')
@RequierePermisos('config.administrar')
export class ConfiguracionController {
  constructor(
    private readonly configuracion: ConfiguracionService,
    private readonly retenciones: RetencionesConfigService,
  ) {}

  @Get('empresa')
  empresa() {
    return this.configuracion.empresa();
  }

  @Patch('empresa')
  guardar(@Body() dto: ActualizarEmpresaDto) {
    return this.configuracion.guardarEmpresa(dto);
  }

  /* ─────────────────────────── retenciones ─────────────────────────── */

  /** Catálogo de conceptos + UVT cargados + avisos de lo que no va a retener. */
  @Get('retenciones')
  retencionesListar() {
    return this.retenciones.listar();
  }

  @Post('retenciones/conceptos')
  retencionesCrear(@Body() dto: GuardarConceptoRetencionDto) {
    return this.retenciones.crear(dto);
  }

  @Patch('retenciones/conceptos/:id')
  retencionesActualizar(@Param('id') id: string, @Body() dto: GuardarConceptoRetencionDto) {
    return this.retenciones.actualizar(id, dto);
  }

  @Delete('retenciones/conceptos/:id')
  retencionesEliminar(@Param('id') id: string) {
    return this.retenciones.eliminar(id);
  }

  /** El UVT del año: sin él, los conceptos con base mínima no se aplican. */
  @Put('retenciones/uvt')
  retencionesUvt(@Body() dto: GuardarUvtDto) {
    return this.retenciones.guardarUvt(dto);
  }
}
