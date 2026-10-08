import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@ferreteria/db';
import { PrismaService } from '../prisma/prisma.service';

export interface EntradaAuditoria {
  usuarioId?: string | null;
  accion: string;
  entidad: string;
  entidadId?: string | null;
  detalle?: unknown;
  ip?: string | null;
}

/** Clave de advisory lock: serializa la construcción de la cadena de hashes. */
const LOCK_KEY = 4823710;

/** Campos que NUNCA deben quedar en el detalle de auditoría. */
const CAMPOS_SENSIBLES = new Set([
  'password',
  'passwordHash',
  'currentPassword',
  'nuevaPassword',
  'refreshToken',
  'accessToken',
  'token',
]);

@Injectable()
export class AuditoriaService {
  private readonly logger = new Logger(AuditoriaService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Registra un evento en la bitácora inmutable. Cada fila encadena su `hash`
   * con el `hashPrevio` de la fila anterior (estilo blockchain): alterar o
   * borrar una fila rompe la cadena y `verificar()` lo detecta.
   *
   * La auditoría NUNCA debe tumbar la operación de negocio: los errores se
   * loguean y se tragan.
   */
  async registrar(e: EntradaAuditoria): Promise<void> {
    const creadoEn = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        // Serializa a nivel de transacción: solo un escritor construye cadena.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;

        // La cola real de la cadena = la fila cuyo hash nadie referencia.
        const cola = await tx.$queryRaw<{ hash: string }[]>`
          SELECT a.hash FROM auditoria a
          WHERE NOT EXISTS (
            SELECT 1 FROM auditoria b WHERE b.hash_previo = a.hash
          )
          LIMIT 1`;
        const hashPrevio = cola[0]?.hash ?? null;

        const detalle = e.detalle === undefined ? null : this.sanitizar(e.detalle);
        const hash = this.calcularHash({
          hashPrevio,
          usuarioId: e.usuarioId ?? null,
          accion: e.accion,
          entidad: e.entidad,
          entidadId: e.entidadId ?? null,
          detalle,
          creadoEn,
        });

        await tx.auditoria.create({
          data: {
            usuarioId: e.usuarioId ?? null,
            accion: e.accion,
            entidad: e.entidad,
            entidadId: e.entidadId ?? null,
            detalle: (detalle ?? Prisma.JsonNull) as Prisma.InputJsonValue,
            ip: e.ip ?? null,
            hashPrevio,
            hash,
            creadoEn,
          },
        });
      });
    } catch (err) {
      this.logger.error(
        `No se pudo registrar auditoría (${e.accion} ${e.entidad})`,
        err as Error,
      );
    }
  }

  /**
   * Recorre la cadena en orden y recalcula cada hash. Detecta filas alteradas,
   * eslabones rotos (hashPrevio que no cuadra) y filas borradas de en medio.
   */
  async verificar(): Promise<{
    ok: boolean;
    total: number;
    verificadas: number;
    rota?: { id: string; motivo: string };
  }> {
    const filas = await this.prisma.auditoria.findMany();
    if (filas.length === 0) return { ok: true, total: 0, verificadas: 0 };

    // La cadena se recorre SIGUIENDO LOS ENLACES, no ordenando por fecha.
    //
    // Ordenar por `creadoEn` parecía natural, pero bajo concurrencia varias
    // filas caen en el mismo milisegundo y el desempate por id (cuid) no tiene
    // por qué coincidir con el orden real de la cadena: el verificador
    // recorría en un orden distinto al de encadenamiento y denunciaba una
    // ruptura inexistente. Se detectó con la prueba de carga del POS (150
    // ventas simultáneas), con la cadena intacta y sin hashes repetidos.
    const porHashPrevio = new Map<string, typeof filas>();
    const cabezas: typeof filas = [];
    for (const f of filas) {
      if (f.hashPrevio == null) {
        cabezas.push(f);
        continue;
      }
      const grupo = porHashPrevio.get(f.hashPrevio);
      if (grupo) grupo.push(f);
      else porHashPrevio.set(f.hashPrevio, [f]);
    }

    if (cabezas.length !== 1) {
      return {
        ok: false,
        total: filas.length,
        verificadas: 0,
        rota: {
          id: cabezas[0]?.id ?? '',
          motivo:
            cabezas.length === 0
              ? 'No se encuentra el primer registro de la cadena (fue borrado).'
              : `Hay ${cabezas.length} registros sin eslabón previo: la cadena está partida.`,
        },
      };
    }

    let actual: (typeof filas)[number] | undefined = cabezas[0];
    let hashPrevio: string | null = null;
    let verificadas = 0;

    while (actual) {
      const recalculado = this.calcularHash({
        hashPrevio,
        usuarioId: actual.usuarioId ?? null,
        accion: actual.accion,
        entidad: actual.entidad,
        entidadId: actual.entidadId ?? null,
        detalle: (actual.detalle ?? null) as unknown,
        creadoEn: actual.creadoEn,
      });
      if (recalculado !== actual.hash) {
        return {
          ok: false,
          total: filas.length,
          verificadas,
          rota: { id: actual.id, motivo: 'El contenido de la fila fue alterado (hash no coincide).' },
        };
      }
      verificadas += 1;

      const siguientes = porHashPrevio.get(actual.hash) ?? [];
      if (siguientes.length > 1) {
        return {
          ok: false,
          total: filas.length,
          verificadas,
          rota: {
            id: siguientes[1]?.id ?? '',
            motivo: 'Dos registros cuelgan del mismo eslabón: la cadena fue bifurcada.',
          },
        };
      }
      hashPrevio = actual.hash;
      actual = siguientes[0];
    }

    // Si sobran filas es que quedaron sueltas: alguien borró un eslabón del medio.
    if (verificadas !== filas.length) {
      return {
        ok: false,
        total: filas.length,
        verificadas,
        rota: {
          id: '',
          motivo: `${filas.length - verificadas} registro(s) quedaron fuera de la cadena (se borró un eslabón intermedio).`,
        },
      };
    }

    return { ok: true, total: filas.length, verificadas };
  }

  /** Bitácora paginada con filtros (más reciente primero). */
  async listar(q: {
    entidad?: string;
    entidadId?: string;
    usuarioId?: string;
    accion?: string;
    desde?: string;
    hasta?: string;
    limit?: number;
    offset?: number;
  }) {
    const where: Prisma.AuditoriaWhereInput = {};
    if (q.entidad) where.entidad = q.entidad;
    if (q.entidadId) where.entidadId = q.entidadId;
    if (q.usuarioId) where.usuarioId = q.usuarioId;
    if (q.accion) where.accion = q.accion;
    if (q.desde || q.hasta) {
      where.creadoEn = {};
      if (q.desde) where.creadoEn.gte = new Date(q.desde);
      if (q.hasta) where.creadoEn.lte = new Date(q.hasta);
    }

    const take = q.limit ?? 50;
    const skip = q.offset ?? 0;
    const [total, filas] = await this.prisma.$transaction([
      this.prisma.auditoria.count({ where }),
      this.prisma.auditoria.findMany({
        where,
        orderBy: [{ creadoEn: 'desc' }, { id: 'desc' }],
        take,
        skip,
      }),
    ]);

    // No hay FK Auditoria→Usuario (bitácora desacoplada): resolvemos aparte.
    const ids = [...new Set(filas.map((f) => f.usuarioId).filter((v): v is string => !!v))];
    const usuarios = ids.length
      ? await this.prisma.usuario.findMany({
          where: { id: { in: ids } },
          select: { id: true, email: true, nombre: true },
        })
      : [];
    const porId = new Map(usuarios.map((u) => [u.id, u]));

    return {
      total,
      limit: take,
      offset: skip,
      items: filas.map((f) => {
        const u = f.usuarioId ? porId.get(f.usuarioId) : undefined;
        return {
          id: f.id,
          accion: f.accion,
          entidad: f.entidad,
          entidadId: f.entidadId,
          usuarioId: f.usuarioId,
          usuarioEmail: u?.email ?? null,
          usuarioNombre: u?.nombre ?? null,
          ip: f.ip,
          detalle: f.detalle,
          creadoEn: f.creadoEn,
        };
      }),
    };
  }

  // ── Internos ──

  /** Hash SHA-256 sobre una representación canónica y estable de la fila. */
  private calcularHash(row: {
    hashPrevio: string | null;
    usuarioId: string | null;
    accion: string;
    entidad: string;
    entidadId: string | null;
    detalle: unknown;
    creadoEn: Date;
  }): string {
    const canonico = JSON.stringify([
      row.hashPrevio ?? '',
      row.usuarioId ?? '',
      row.accion,
      row.entidad,
      row.entidadId ?? '',
      this.estable(row.detalle),
      row.creadoEn.toISOString(),
    ]);
    return createHash('sha256').update(canonico).digest('hex');
  }

  /** Serialización con claves ordenadas para que el hash sea reproducible. */
  private estable(valor: unknown): string {
    const orden = (v: unknown): unknown => {
      if (v === null || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map(orden);
      return Object.keys(v as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          acc[k] = orden((v as Record<string, unknown>)[k]);
          return acc;
        }, {});
    };
    return JSON.stringify(orden(valor) ?? null);
  }

  /** Copia recursiva enmascarando campos sensibles (passwords, tokens). */
  private sanitizar(valor: unknown): unknown {
    if (valor === null || typeof valor !== 'object') return valor;
    if (Array.isArray(valor)) return valor.map((v) => this.sanitizar(v));
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valor as Record<string, unknown>)) {
      out[k] = CAMPOS_SENSIBLES.has(k) ? '«oculto»' : this.sanitizar(v);
    }
    return out;
  }
}
