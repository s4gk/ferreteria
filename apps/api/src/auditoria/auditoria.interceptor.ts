import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import type { Request } from 'express';
import type { UsuarioActual } from '../common/decorators/current-user.decorator';
import { AuditoriaService } from './auditoria.service';

/** Métodos que mutan estado → se auditan. */
const METODO_ACCION: Record<string, string> = {
  POST: 'CREAR',
  PUT: 'ACTUALIZAR',
  PATCH: 'ACTUALIZAR',
  DELETE: 'ELIMINAR',
};

/**
 * Rutas que NO se auditan aquí: el login/refresh/logout los registra
 * AuthService (necesita el usuarioId resuelto y el resultado ok/fallido);
 * /auth/me es lectura.
 */
const RUTAS_IGNORADAS = [/^\/?auth\//];

/** Palabras en la ruta que refinan la acción más allá del método HTTP. */
const ACCION_POR_RUTA: Array<[RegExp, string]> = [
  [/\/anular/i, 'ANULAR'],
  [/\/cerrar/i, 'CERRAR'],
  [/\/abrir/i, 'ABRIR'],
  [/\/recibir/i, 'RECIBIR'],
  [/\/pagar/i, 'PAGAR'],
  [/\/enviar/i, 'ENVIAR'],
  [/\/transmitir/i, 'TRANSMITIR'],
];

@Injectable()
export class AuditoriaInterceptor implements NestInterceptor {
  constructor(private readonly auditoria: AuditoriaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();

    const req = context.switchToHttp().getRequest<Request>();
    const metodo = req.method.toUpperCase();
    const accionBase = METODO_ACCION[metodo];

    // Solo mutaciones y rutas no ignoradas.
    const ruta = this.rutaLimpia(req);
    if (!accionBase || RUTAS_IGNORADAS.some((r) => r.test(ruta))) {
      return next.handle();
    }

    const usuario = req.user as UsuarioActual | undefined;
    const accion = this.refinarAccion(ruta, accionBase);
    const entidad = this.entidadDeRuta(ruta);
    const ip = this.ipDe(req);

    return next.handle().pipe(
      tap((respuesta) => {
        // Solo llega aquí si el handler terminó OK (los errores no emiten next).
        const entidadId = this.entidadIdDe(respuesta, req);
        void this.auditoria.registrar({
          usuarioId: usuario?.id ?? null,
          accion,
          entidad,
          entidadId,
          detalle: {
            metodo,
            ruta,
            params: this.limpiar(req.params),
            query: this.limpiar(req.query),
            body: this.limpiar(req.body),
          },
          ip,
        });
      }),
    );
  }

  private rutaLimpia(req: Request): string {
    const url = (req.originalUrl || req.url || '').split('?')[0] ?? '';
    // El API corre bajo prefijo global /api.
    return url.replace(/^\/api(?=\/|$)/, '') || '/';
  }

  private refinarAccion(ruta: string, base: string): string {
    for (const [re, accion] of ACCION_POR_RUTA) if (re.test(ruta)) return accion;
    return base;
  }

  /** Primer segmento significativo de la ruta (p.ej. /ventas/:id → "ventas"). */
  private entidadDeRuta(ruta: string): string {
    const seg = ruta.split('/').filter(Boolean);
    return seg[0] ?? 'desconocido';
  }

  private entidadIdDe(respuesta: unknown, req: Request): string | null {
    const r = respuesta as Record<string, unknown> | null | undefined;
    if (r && typeof r === 'object') {
      if (typeof r.id === 'string') return r.id;
      const doc = r.documentoFiscal as Record<string, unknown> | undefined;
      if (doc && typeof doc.id === 'string') return doc.id;
    }
    const params = req.params as Record<string, string>;
    return params?.id ?? null;
  }

  private ipDe(req: Request): string | null {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.length) return (fwd.split(',')[0] ?? '').trim();
    return req.ip ?? null;
  }

  private limpiar(obj: unknown): unknown {
    if (!obj || typeof obj !== 'object') return obj ?? null;
    return Object.keys(obj as object).length ? obj : null;
  }
}
