import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MetodoPago, Prisma } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { CargarExtractoDto, ConciliarDto, TipoInterno } from './dto/finanzas.dto';

/**
 * CONCILIACIÓN BANCARIA.
 *
 * El problema real que resuelve: la ferretería cobra por transferencia y
 * datáfono, y hoy eso queda registrado en el ERP sin ninguna forma de saber si
 * la plata efectivamente llegó al banco. El efectivo sí tiene control (el
 * arqueo del turno); lo que entra por banco, no.
 *
 * Dos lados que deben cuadrar:
 *   - **Banco**: las filas del extracto (`movimiento_bancario`), cargadas por
 *     el operador.
 *   - **ERP (libros)**: los cobros y pagos que NO son efectivo —
 *       · `PagoLinea`      → venta cobrada por transferencia/datáfono/cheque
 *       · `ReciboCaja`     → recaudo de cartera por esos medios
 *       · `PagoProveedor`  → plata que sale a proveedores
 *
 * El efectivo se excluye a propósito: no pasa por el banco, se controla en el
 * arqueo. Mezclarlo aquí produciría diferencias permanentes que no significan
 * nada.
 */

/** Medios que sí llegan al banco. El efectivo va al arqueo, no aquí. */
const MEDIOS_BANCARIOS: MetodoPago[] = [MetodoPago.TRANSFERENCIA, MetodoPago.DATAFONO, MetodoPago.CHEQUE];

/** Ventana de días en la que se considera que dos movimientos pueden ser el mismo. */
const DIAS_TOLERANCIA = 5;

export interface MovimientoInterno {
  id: string;
  tipo: TipoInterno;
  fecha: Date;
  descripcion: string;
  /** Positivo entra, negativo sale — mismo criterio que el extracto. */
  monto: number;
  metodo: MetodoPago;
  referencia: string | null;
  tercero: string | null;
}

@Injectable()
export class FinanzasService {
  constructor(private readonly prisma: PrismaService) {}

  private rango(desde?: string, hasta?: string) {
    const fin = hasta ? new Date(hasta) : new Date();
    const ini = desde ? new Date(desde) : new Date(fin.getTime() - 30 * 86_400_000);
    // El extracto trae fechas sin hora; se toma el día completo.
    fin.setHours(23, 59, 59, 999);
    ini.setHours(0, 0, 0, 0);
    return { ini, fin };
  }

  // ───────────────────────── Lado banco ─────────────────────────

  async listarMovimientos(filtros: { desde?: string; hasta?: string; conciliado?: boolean; q?: string }) {
    const { ini, fin } = this.rango(filtros.desde, filtros.hasta);
    const where: Prisma.MovimientoBancarioWhereInput = { fecha: { gte: ini, lte: fin } };
    if (filtros.conciliado !== undefined) where.conciliado = filtros.conciliado;
    if (filtros.q) {
      where.OR = [
        { descripcion: { contains: filtros.q, mode: 'insensitive' } },
        { referencia: { contains: filtros.q, mode: 'insensitive' } },
      ];
    }

    const movimientos = await this.prisma.movimientoBancario.findMany({
      where,
      orderBy: [{ fecha: 'desc' }, { creadoEn: 'desc' }],
      take: 1000,
    });

    // Se resuelve a qué documento interno quedó cruzado cada uno, para poder
    // mostrarlo sin que el front tenga que pedir cada documento por separado.
    const internos = await this.internosPorId(
      movimientos.filter((m) => m.refId && m.refTipo).map((m) => ({ tipo: m.refTipo as TipoInterno, id: m.refId! })),
    );

    return movimientos.map((m) => ({
      id: m.id,
      fecha: m.fecha,
      descripcion: m.descripcion,
      monto: new Decimal(m.monto.toString()).toNumber(),
      referencia: m.referencia,
      conciliado: m.conciliado,
      cruzadoCon: m.refId ? (internos.get(`${m.refTipo}:${m.refId}`) ?? null) : null,
    }));
  }

  /**
   * Carga las filas del extracto.
   *
   * Recargar el mismo archivo es un accidente frecuente, y duplicar el extracto
   * arruina la conciliación, así que se descartan las filas que ya existen con
   * la misma fecha, monto y referencia.
   */
  async cargarExtracto(dto: CargarExtractoDto) {
    const existentes = await this.prisma.movimientoBancario.findMany({
      select: { fecha: true, monto: true, referencia: true, descripcion: true },
    });
    const clave = (f: Date, monto: string, ref: string | null, desc: string) =>
      `${f.toISOString().slice(0, 10)}|${monto}|${ref ?? ''}|${desc.trim().toLowerCase()}`;
    const yaHay = new Set(
      existentes.map((e) => clave(e.fecha, new Decimal(e.monto.toString()).toFixed(2), e.referencia, e.descripcion)),
    );

    const nuevos: Prisma.MovimientoBancarioCreateManyInput[] = [];
    let duplicados = 0;
    for (const linea of dto.movimientos) {
      const fecha = new Date(linea.fecha);
      if (Number.isNaN(fecha.getTime())) throw new BadRequestException(`Fecha inválida: ${linea.fecha}`);
      const monto = new Decimal(linea.monto).toFixed(2);
      const k = clave(fecha, monto, linea.referencia ?? null, linea.descripcion);
      if (yaHay.has(k)) { duplicados++; continue; }
      yaHay.add(k);
      nuevos.push({
        fecha,
        descripcion: linea.descripcion.trim(),
        monto,
        referencia: linea.referencia?.trim() || null,
      });
    }

    if (nuevos.length) await this.prisma.movimientoBancario.createMany({ data: nuevos });
    return { cargados: nuevos.length, duplicadosIgnorados: duplicados };
  }

  async eliminarMovimiento(id: string) {
    const m = await this.prisma.movimientoBancario.findUnique({ where: { id } });
    if (!m) throw new NotFoundException('Movimiento bancario no encontrado');
    if (m.conciliado) {
      throw new BadRequestException('El movimiento está conciliado; primero deshaz el cruce');
    }
    await this.prisma.movimientoBancario.delete({ where: { id } });
    return { eliminado: true };
  }

  // ───────────────────────── Lado ERP ─────────────────────────

  /** Claves `tipo:id` de los documentos internos ya cruzados con el extracto. */
  private async yaCruzados(): Promise<Set<string>> {
    const filas = await this.prisma.movimientoBancario.findMany({
      where: { refId: { not: null } },
      select: { refTipo: true, refId: true },
    });
    return new Set(filas.map((f) => `${f.refTipo}:${f.refId}`));
  }

  /** Todos los cobros/pagos por banco del período, con su signo. */
  private async movimientosInternos(ini: Date, fin: Date): Promise<MovimientoInterno[]> {
    const [pagosVenta, recibos, pagosProveedor] = await Promise.all([
      this.prisma.pagoLinea.findMany({
        where: {
          metodo: { in: MEDIOS_BANCARIOS },
          creadoEn: { gte: ini, lte: fin },
          // Una factura anulada no debería aparecer esperando plata.
          factura: { estado: { not: 'ANULADA' } },
        },
        include: {
          factura: {
            select: {
              tercero: { select: { nombre: true } },
              adquirenteNombre: true,
              documentoFiscal: { select: { prefijo: true, numero: true } },
            },
          },
        },
      }),
      this.prisma.reciboCaja.findMany({
        where: { metodo: { in: MEDIOS_BANCARIOS }, creadoEn: { gte: ini, lte: fin } },
        include: { tercero: { select: { nombre: true } } },
      }),
      this.prisma.pagoProveedor.findMany({
        where: { metodo: { in: MEDIOS_BANCARIOS }, creadoEn: { gte: ini, lte: fin } },
        include: { cxp: { select: { tercero: { select: { nombre: true } } } } },
      }),
    ]);

    const internos: MovimientoInterno[] = [];

    for (const p of pagosVenta) {
      const doc = p.factura.documentoFiscal;
      internos.push({
        id: p.id,
        tipo: 'PAGO_VENTA',
        fecha: p.creadoEn,
        descripcion: `Venta ${doc ? `${doc.prefijo}-${doc.numero}` : 's/n'} · ${p.factura.tercero?.nombre ?? p.factura.adquirenteNombre ?? 'Consumidor final'}`,
        monto: new Decimal(p.monto.toString()).toNumber(),
        metodo: p.metodo,
        referencia: p.referencia,
        tercero: p.factura.tercero?.nombre ?? p.factura.adquirenteNombre ?? null,
      });
    }

    for (const r of recibos) {
      internos.push({
        id: r.id,
        tipo: 'RECIBO_CAJA',
        fecha: r.creadoEn,
        descripcion: `Recaudo cartera ${r.numero} · ${r.tercero.nombre}`,
        monto: new Decimal(r.total.toString()).toNumber(),
        metodo: r.metodo,
        referencia: r.referencia,
        tercero: r.tercero.nombre,
      });
    }

    for (const p of pagosProveedor) {
      internos.push({
        id: p.id,
        tipo: 'PAGO_PROVEEDOR',
        fecha: p.creadoEn,
        // Sale plata: negativo, igual que en el extracto.
        descripcion: `Pago a proveedor · ${p.cxp.tercero.nombre}`,
        monto: new Decimal(p.monto.toString()).neg().toNumber(),
        metodo: p.metodo,
        referencia: p.referencia,
        tercero: p.cxp.tercero.nombre,
      });
    }

    return internos.sort((a, b) => b.fecha.getTime() - a.fecha.getTime());
  }

  /** Resuelve documentos internos concretos por (tipo, id), para mostrarlos. */
  private async internosPorId(refs: Array<{ tipo: TipoInterno; id: string }>) {
    const mapa = new Map<string, MovimientoInterno>();
    if (!refs.length) return mapa;

    const porTipo = (t: TipoInterno) => refs.filter((r) => r.tipo === t).map((r) => r.id);

    const [pagos, recibos, provs] = await Promise.all([
      this.prisma.pagoLinea.findMany({
        where: { id: { in: porTipo('PAGO_VENTA') } },
        include: {
          factura: {
            select: {
              tercero: { select: { nombre: true } },
              adquirenteNombre: true,
              documentoFiscal: { select: { prefijo: true, numero: true } },
            },
          },
        },
      }),
      this.prisma.reciboCaja.findMany({
        where: { id: { in: porTipo('RECIBO_CAJA') } },
        include: { tercero: { select: { nombre: true } } },
      }),
      this.prisma.pagoProveedor.findMany({
        where: { id: { in: porTipo('PAGO_PROVEEDOR') } },
        include: { cxp: { select: { tercero: { select: { nombre: true } } } } },
      }),
    ]);

    for (const p of pagos) {
      const doc = p.factura.documentoFiscal;
      mapa.set(`PAGO_VENTA:${p.id}`, {
        id: p.id, tipo: 'PAGO_VENTA', fecha: p.creadoEn,
        descripcion: `Venta ${doc ? `${doc.prefijo}-${doc.numero}` : 's/n'}`,
        monto: new Decimal(p.monto.toString()).toNumber(), metodo: p.metodo, referencia: p.referencia,
        tercero: p.factura.tercero?.nombre ?? p.factura.adquirenteNombre ?? null,
      });
    }
    for (const r of recibos) {
      mapa.set(`RECIBO_CAJA:${r.id}`, {
        id: r.id, tipo: 'RECIBO_CAJA', fecha: r.creadoEn,
        descripcion: `Recaudo ${r.numero}`, monto: new Decimal(r.total.toString()).toNumber(),
        metodo: r.metodo, referencia: r.referencia, tercero: r.tercero.nombre,
      });
    }
    for (const p of provs) {
      mapa.set(`PAGO_PROVEEDOR:${p.id}`, {
        id: p.id, tipo: 'PAGO_PROVEEDOR', fecha: p.creadoEn,
        descripcion: 'Pago a proveedor', monto: new Decimal(p.monto.toString()).neg().toNumber(),
        metodo: p.metodo, referencia: p.referencia, tercero: p.cxp.tercero.nombre,
      });
    }
    return mapa;
  }

  /** Cobros/pagos del ERP que todavía no aparecen en el extracto. */
  async pendientesInternos(desde?: string, hasta?: string) {
    const { ini, fin } = this.rango(desde, hasta);
    const [internos, cruzados] = await Promise.all([this.movimientosInternos(ini, fin), this.yaCruzados()]);
    return internos.filter((i) => !cruzados.has(`${i.tipo}:${i.id}`));
  }

  // ───────────────────────── Cruce ─────────────────────────

  /**
   * Propone cruces entre el extracto y los libros.
   *
   * Criterio: mismo monto exacto (con su signo) y fecha dentro de ±5 días.
   * Si además coincide la referencia, o si es el ÚNICO candidato posible, la
   * confianza es alta y `conciliarAutomatico` lo aplica solo. Cuando hay varios
   * candidatos del mismo monto no se adivina: se dejan para que una persona
   * decida, porque cruzar mal es peor que no cruzar.
   */
  async sugerencias(desde?: string, hasta?: string) {
    const { ini, fin } = this.rango(desde, hasta);
    const [banco, internos, cruzados] = await Promise.all([
      this.prisma.movimientoBancario.findMany({
        where: { fecha: { gte: ini, lte: fin }, conciliado: false },
        orderBy: { fecha: 'asc' },
      }),
      this.movimientosInternos(ini, fin),
      this.yaCruzados(),
    ]);

    const libres = internos.filter((i) => !cruzados.has(`${i.tipo}:${i.id}`));
    const usados = new Set<string>();
    const sugerencias: Array<{
      movimientoBancarioId: string;
      banco: { fecha: Date; descripcion: string; monto: number; referencia: string | null };
      interno: MovimientoInterno;
      confianza: 'alta' | 'media';
      motivo: string;
    }> = [];

    for (const b of banco) {
      const montoBanco = new Decimal(b.monto.toString());
      const candidatos = libres.filter((i) => {
        if (usados.has(`${i.tipo}:${i.id}`)) return false;
        if (!montoBanco.equals(i.monto)) return false;
        const dias = Math.abs(b.fecha.getTime() - i.fecha.getTime()) / 86_400_000;
        return dias <= DIAS_TOLERANCIA;
      });
      if (!candidatos.length) continue;

      const refBanco = (b.referencia ?? '').trim().toLowerCase();
      const porReferencia = refBanco
        ? candidatos.filter((c) => (c.referencia ?? '').trim().toLowerCase() === refBanco)
        : [];

      let elegido: MovimientoInterno | undefined;
      let confianza: 'alta' | 'media' = 'media';
      let motivo = '';

      if (porReferencia.length === 1) {
        elegido = porReferencia[0];
        confianza = 'alta';
        motivo = 'mismo monto y misma referencia';
      } else if (candidatos.length === 1) {
        elegido = candidatos[0];
        confianza = 'alta';
        motivo = 'mismo monto y único candidato en la ventana de fechas';
      } else {
        elegido = candidatos[0];
        motivo = `mismo monto, pero hay ${candidatos.length} candidatos: revísalo`;
      }

      if (!elegido) continue;
      if (confianza === 'alta') usados.add(`${elegido.tipo}:${elegido.id}`);

      sugerencias.push({
        movimientoBancarioId: b.id,
        banco: {
          fecha: b.fecha,
          descripcion: b.descripcion,
          monto: montoBanco.toNumber(),
          referencia: b.referencia,
        },
        interno: elegido,
        confianza,
        motivo,
      });
    }

    return sugerencias;
  }

  async conciliar(movimientoId: string, dto: ConciliarDto) {
    const mov = await this.prisma.movimientoBancario.findUnique({ where: { id: movimientoId } });
    if (!mov) throw new NotFoundException('Movimiento bancario no encontrado');
    if (mov.conciliado) throw new BadRequestException('Ese movimiento ya está conciliado');

    // Un documento interno no puede quedar cruzado con dos filas del extracto:
    // sería contar la misma plata dos veces.
    const otro = await this.prisma.movimientoBancario.findFirst({
      where: { refTipo: dto.refTipo, refId: dto.refId, id: { not: movimientoId } },
    });
    if (otro) throw new ConflictException('Ese documento del ERP ya está cruzado con otro movimiento del extracto');

    const internos = await this.internosPorId([{ tipo: dto.refTipo, id: dto.refId }]);
    const interno = internos.get(`${dto.refTipo}:${dto.refId}`);
    if (!interno) throw new NotFoundException('No se encontró el documento del ERP indicado');

    await this.prisma.movimientoBancario.update({
      where: { id: movimientoId },
      data: { conciliado: true, refTipo: dto.refTipo, refId: dto.refId },
    });

    const diferencia = new Decimal(mov.monto.toString()).minus(interno.monto);
    return {
      conciliado: true,
      // Se permite cruzar montos distintos (comisiones, retenciones del datáfono),
      // pero se devuelve la diferencia para que quede a la vista.
      diferencia: diferencia.toNumber(),
      aviso: diferencia.isZero() ? null : 'El monto del banco no coincide exactamente con el del ERP',
    };
  }

  async desconciliar(movimientoId: string) {
    const mov = await this.prisma.movimientoBancario.findUnique({ where: { id: movimientoId } });
    if (!mov) throw new NotFoundException('Movimiento bancario no encontrado');
    await this.prisma.movimientoBancario.update({
      where: { id: movimientoId },
      data: { conciliado: false, refTipo: null, refId: null },
    });
    return { conciliado: false };
  }

  /** Aplica solo las sugerencias de confianza alta. */
  async conciliarAutomatico(desde?: string, hasta?: string) {
    const sugerencias = await this.sugerencias(desde, hasta);
    const altas = sugerencias.filter((s) => s.confianza === 'alta');

    let aplicadas = 0;
    for (const s of altas) {
      try {
        await this.conciliar(s.movimientoBancarioId, { refTipo: s.interno.tipo, refId: s.interno.id });
        aplicadas++;
      } catch {
        // Otro cruce ganó la carrera; se deja para revisión manual.
      }
    }
    return {
      aplicadas,
      revisarManualmente: sugerencias.length - altas.length,
    };
  }

  // ───────────────────────── Resumen ─────────────────────────

  /**
   * El cuadro que se mira para saber si la conciliación está sana:
   * cuánto dice el banco, cuánto dicen los libros y de dónde sale la diferencia.
   */
  async resumen(desde?: string, hasta?: string) {
    const { ini, fin } = this.rango(desde, hasta);
    const [banco, internos, cruzados] = await Promise.all([
      this.prisma.movimientoBancario.findMany({ where: { fecha: { gte: ini, lte: fin } } }),
      this.movimientosInternos(ini, fin),
      this.yaCruzados(),
    ]);

    const suma = (xs: Array<Decimal.Value>) => xs.reduce((a: Decimal, b) => a.plus(b), new Decimal(0));
    const totalBanco = suma(banco.map((b) => b.monto.toString()));
    const totalLibros = suma(internos.map((i) => i.monto));

    const bancoSinCruzar = banco.filter((b) => !b.conciliado);
    const librosSinCruzar = internos.filter((i) => !cruzados.has(`${i.tipo}:${i.id}`));

    return {
      desde: ini,
      hasta: fin,
      totalBanco: totalBanco.toNumber(),
      totalLibros: totalLibros.toNumber(),
      diferencia: totalBanco.minus(totalLibros).toNumber(),
      movimientosBanco: banco.length,
      bancoConciliados: banco.length - bancoSinCruzar.length,
      bancoSinConciliar: bancoSinCruzar.length,
      montoBancoSinConciliar: suma(bancoSinCruzar.map((b) => b.monto.toString())).toNumber(),
      movimientosLibros: internos.length,
      librosSinConciliar: librosSinCruzar.length,
      montoLibrosSinConciliar: suma(librosSinCruzar.map((i) => i.monto)).toNumber(),
    };
  }
}
