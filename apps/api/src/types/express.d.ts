import type { UsuarioActual } from '../common/decorators/current-user.decorator';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UsuarioActual;
    }
  }
}

export {};
