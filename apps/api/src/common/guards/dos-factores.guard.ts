import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { UsuarioActual } from '../decorators/current-user.decorator';

/** Rol al que se le exige segundo factor. */
const ROL_PROTEGIDO = 'ADMIN';

/**
 * Rutas que siguen abiertas para un administrador sin 2FA: son exactamente las
 * que necesita para *salir* de esa situación (ver quién es, montar el segundo
 * factor, cambiar su clave provisional, cerrar sesión). Sin esto el guard se
 * convertiría en un candado sin llave.
 */
const RUTAS_LIBRES = [
  /^\/?api\/auth\//,
  /^\/?auth\//,
  /^\/?api\/health/,
  /^\/?health/,
];

/**
 * Exige segundo factor a las cuentas administrativas.
 *
 * La cuenta de administrador puede anular facturas, tocar precios, crear
 * usuarios y leer toda la auditoría: una contraseña sola no es defensa
 * suficiente. Se activa con `EXIGIR_2FA_ADMIN=on` (así queda apagado en el
 * entorno de pruebas y encendido en producción).
 */
@Injectable()
export class DosFactoresGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  private get exigido(): boolean {
    return String(this.config.get('EXIGIR_2FA_ADMIN') ?? 'off').toLowerCase() === 'on';
  }

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (!this.exigido) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: UsuarioActual & { dosFactores?: boolean } }>();
    const user = req.user;
    // Sin usuario resuelto, deciden los guards de autenticación/permisos.
    if (!user) return true;
    if (!(user.roles ?? []).includes(ROL_PROTEGIDO)) return true;

    const ruta = req.path ?? req.url ?? '';
    if (RUTAS_LIBRES.some((r) => r.test(ruta))) return true;

    // El token dice que sí: no hace falta ir a la base (caso normal).
    if (user.dosFactores) return true;

    // El token puede estar viejo (recién activó el 2FA y aún no rotó). La base
    // manda. Esta consulta solo ocurre para un admin sin 2FA en el token, que
    // es justo quien está bloqueado y hace pocas peticiones.
    const u = await this.prisma.usuario.findUnique({
      where: { id: user.id },
      select: { twoFactorActivo: true },
    });
    if (u?.twoFactorActivo) return true;

    throw new ForbiddenException({
      message:
        'Esta cuenta administrativa debe activar la verificación en dos pasos antes de operar.',
      code: '2FA_OBLIGATORIO',
    });
  }
}
