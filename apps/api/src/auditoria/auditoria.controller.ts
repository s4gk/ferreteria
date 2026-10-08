import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { AuditoriaService } from './auditoria.service';
import { ConsultarAuditoriaDto } from './dto/auditoria.dto';

@ApiTags('auditoria')
@ApiBearerAuth()
@Controller('auditoria')
@RequierePermisos('auditoria.leer')
export class AuditoriaController {
  constructor(private readonly auditoria: AuditoriaService) {}

  /** Bitácora paginada con filtros. */
  @Get()
  listar(@Query() q: ConsultarAuditoriaDto) {
    return this.auditoria.listar(q);
  }

  /** Verifica la integridad de la cadena de hashes (anti-manipulación). */
  @Get('verificar')
  verificar() {
    return this.auditoria.verificar();
  }
}
