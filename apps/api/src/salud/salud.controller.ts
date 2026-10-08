import { BadRequestException, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { sentryHabilitado } from '../instrument';
import { SaludService } from './salud.service';

@ApiTags('salud')
@ApiBearerAuth()
@Controller('salud')
@RequierePermisos('config.administrar')
export class SaludController {
  constructor(private readonly salud: SaludService) {}

  /**
   * Radiografía operativa del sistema: backups, integridad del kardex y de la
   * auditoría, documentos pendientes ante la DIAN, saldos de cartera, turnos
   * colgados y espacio en disco.
   */
  @Get('sistema')
  sistema() {
    return this.salud.sistema();
  }

  /** ¿Está Sentry recibiendo errores de esta instancia? */
  @Get('observabilidad')
  observabilidad() {
    return {
      sentry: sentryHabilitado ? 'activo' : 'sin DSN (no se reporta nada)',
      entorno: process.env.SENTRY_ENV ?? process.env.NODE_ENV ?? 'development',
      release: process.env.SENTRY_RELEASE ?? null,
    };
  }

  /**
   * Lanza un error a propósito para comprobar que Sentry lo está recibiendo.
   *
   * Existe porque configurar Sentry y *creer* que quedó bien es lo normal: el
   * DSN se pega, nadie vuelve a mirar, y el día que hay un fallo real resulta
   * que nunca llegó nada. Con esto se verifica en diez segundos, y sirve igual
   * en cada despliegue nuevo.
   *
   * Es POST y exige `config.administrar` para que no lo dispare un rastreador.
   */
  @Post('probar-sentry')
  probarSentry() {
    if (!sentryHabilitado) {
      throw new BadRequestException(
        'Sentry no está configurado en esta instancia: falta SENTRY_DSN. No se envió nada.',
      );
    }
    throw new Error(
      `Prueba de Sentry disparada a mano el ${new Date().toISOString()} — si ves esto en Sentry, está funcionando.`,
    );
  }
}
