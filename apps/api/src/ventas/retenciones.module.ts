import { Module } from '@nestjs/common';
import { RetencionesService } from './retenciones.service';

/**
 * El cálculo de retenciones lo consumen dos sitios que no se conocen entre sí:
 * la venta (lo aplica) y la configuración (enseña el diagnóstico de conceptos
 * mal parametrizados). Vive en su propio módulo para que ninguno de los dos
 * tenga que importar al otro.
 */
@Module({
  providers: [RetencionesService],
  exports: [RetencionesService],
})
export class RetencionesModule {}
