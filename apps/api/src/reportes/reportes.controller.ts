import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { RangoFechasDto } from './dto/reportes.dto';
import { ReportesService } from './reportes.service';

@ApiTags('reportes')
@ApiBearerAuth()
@Controller('reportes')
@RequierePermisos('reportes.leer')
export class ReportesController {
  constructor(private readonly reportes: ReportesService) {}

  @Get('ventas')
  ventas(@Query() q: RangoFechasDto) {
    return this.reportes.ventas(q.desde, q.hasta);
  }

  @Get('margen')
  margen(@Query() q: RangoFechasDto) {
    return this.reportes.margen(q.desde, q.hasta, q.limit);
  }

  @Get('top-productos')
  top(@Query() q: RangoFechasDto) {
    return this.reportes.topProductos(q.desde, q.hasta, q.limit);
  }

  @Get('cartera')
  cartera() {
    return this.reportes.cartera();
  }
}
