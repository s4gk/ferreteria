import { All, Controller, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { createAdminHandler } from '@s4gk/wa-agent/admin';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { AgenteService } from './agente.service';

/**
 * Panel de administración del agente, el que trae `@s4gk/wa-agent`: estado del
 * modelo y del transporte, y envío de un mensaje de prueba. El HTML es de la
 * librería — aquí no se escribe interfaz ninguna.
 *
 * La librería avisa de que el panel NO trae autenticación propia, así que va
 * detrás de la del ERP con `config.administrar`, el mismo permiso que la
 * configuración de empresa: sin él, cualquiera con la URL mandaría mensajes
 * desde el número de la empresa.
 *
 * Ruta: `/api/wa-admin`.
 */
@Controller('wa-admin')
@ApiExcludeController()
export class WaAdminController {
  private handler: ReturnType<typeof createAdminHandler> | null = null;

  constructor(private readonly agente: AgenteService) {}

  // `['', '*']` y no solo `'*'`: el comodín de Express NO casa la ruta desnuda,
  // así que `/api/wa-admin` daba 404 y solo respondía `/api/wa-admin/`. Una barra
  // final de más o de menos no puede ser la diferencia entre el panel y un error.
  @RequierePermisos('config.administrar')
  @All(['', '*'])
  async panel(@Req() req: Request, @Res() res: Response) {
    const motor = this.agente.engine;
    if (!motor) return res.status(503).send('El agente de WhatsApp no está configurado.');

    // Se construye perezosamente: el motor nace en `onModuleInit`, después de
    // que Nest instancie este controlador.
    this.handler ??= createAdminHandler(motor, { title: 'WhatsApp · Ferretería' });

    // El handler decide si sirve la PÁGINA o responde a su API mirando si la
    // ruta contiene "/api/". Este backend monta todo bajo el prefijo global
    // `/api`, así que sin quitarlo TODA petición parecería una llamada a su API
    // y el panel no llegaría a pintarse nunca.
    const ruta = req.path.replace(/^\/api(?=\/|$)/, '');
    const salida = await this.handler({
      method: req.method,
      path: ruta,
      body: req.method === 'POST' ? req.body : undefined,
    });
    return res.status(salida.status).set(salida.headers).send(salida.body);
  }
}
