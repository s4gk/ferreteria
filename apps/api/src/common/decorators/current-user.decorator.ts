import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface UsuarioActual {
  id: string;
  email: string;
  roles: string[];
  permisos: string[];
  /** Segundo factor activo, tal como venía en el token al emitirse. */
  dosFactores?: boolean;
}

/** Inyecta el usuario autenticado (extraído del JWT) en el handler. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): UsuarioActual => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
