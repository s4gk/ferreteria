import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ANY_PERMISSION_KEY, PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import type { UsuarioActual } from '../decorators/current-user.decorator';

/**
 * Guard de RBAC. Exige que el usuario tenga TODOS los permisos declarados con
 * @RequierePermisos(...) y AL MENOS UNO de los de @RequiereAlgunPermiso(...).
 * El backend es la autoridad final.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requeridos = this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const alguno = this.reflector.getAllAndOverride<string[]>(ANY_PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const exigeTodos = requeridos && requeridos.length > 0;
    const exigeAlguno = alguno && alguno.length > 0;
    if (!exigeTodos && !exigeAlguno) return true;

    const user = context.switchToHttp().getRequest().user as UsuarioActual | undefined;
    if (!user) throw new ForbiddenException('No autenticado');

    if (exigeTodos && !requeridos.every((p) => user.permisos.includes(p))) {
      throw new ForbiddenException(`Permiso insuficiente. Requiere: ${requeridos.join(', ')}`);
    }
    if (exigeAlguno && !alguno.some((p) => user.permisos.includes(p))) {
      throw new ForbiddenException(
        `Permiso insuficiente. Requiere alguno de: ${alguno.join(', ')}`,
      );
    }
    return true;
  }
}
