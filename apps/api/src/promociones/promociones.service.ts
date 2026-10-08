import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, TipoPromocion } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { CrearPromocionDto } from './dto/promociones.dto';

/** Promoción vigente con sus targets (producto/categoría). */
type PromoVigente = Prisma.PromocionGetPayload<{ include: { productos: true } }>;

export interface ItemPromo {
  productoId: string;
  categoriaId?: string | null;
  cantidad: Decimal;
  precioUnitario: Decimal;
}

export interface DescuentoLinea {
  descuento: Decimal;
  promo?: { id: string; nombre: string; tipo: TipoPromocion };
}

@Injectable()
export class PromocionesService {
  constructor(private readonly prisma: PrismaService) {}

  // ──────────────────────────── Motor ────────────────────────────

  /** Promociones activas y dentro de vigencia (con sus targets). */
  async vigentes(en: Date = new Date()): Promise<PromoVigente[]> {
    return this.prisma.promocion.findMany({
      where: { activa: true, vigenteDesde: { lte: en }, vigenteHasta: { gte: en } },
      include: { productos: true },
    });
  }

  /** ¿La promo aplica al producto/categoría? Sin targets = aplica a TODO. */
  private aplicaA(promo: PromoVigente, productoId: string, categoriaId?: string | null): boolean {
    if (promo.productos.length === 0) return true;
    return promo.productos.some(
      (t) =>
        (t.productoId && t.productoId === productoId) ||
        (t.categoriaId && categoriaId && t.categoriaId === categoriaId),
    );
  }

  /** Descuento de UNA promo sobre una línea (0 si no aplica su condición). */
  private descuentoDe(promo: PromoVigente, item: ItemPromo, contado: boolean): Decimal {
    const bruto = item.precioUnitario.times(item.cantidad);
    const pct = promo.porcentaje ? new Decimal(promo.porcentaje.toString()).div(100) : new Decimal(0);
    switch (promo.tipo) {
      case TipoPromocion.DESCUENTO:
        return bruto.times(pct);
      case TipoPromocion.PRONTO_PAGO:
        return contado ? bruto.times(pct) : new Decimal(0);
      case TipoPromocion.VOLUMEN: {
        const min = promo.cantidadMinima ? new Decimal(promo.cantidadMinima.toString()) : new Decimal(0);
        return item.cantidad.gte(min) && min.gt(0) ? bruto.times(pct) : new Decimal(0);
      }
      case TipoPromocion.NXM: {
        const n = promo.cantidadMinima ? new Decimal(promo.cantidadMinima.toString()) : new Decimal(0);
        const m = promo.cantidadPaga ? new Decimal(promo.cantidadPaga.toString()) : new Decimal(0);
        if (n.lte(0) || m.lte(0) || m.gte(n)) return new Decimal(0);
        const grupos = item.cantidad.div(n).floor();
        const gratis = grupos.times(n.minus(m));
        return gratis.times(item.precioUnitario);
      }
      default:
        return new Decimal(0);
    }
  }

  /** Mejor promoción (mayor descuento) para una línea. */
  descuentoLinea(vigentes: PromoVigente[], item: ItemPromo, contado: boolean): DescuentoLinea {
    let mejor: DescuentoLinea = { descuento: new Decimal(0) };
    const bruto = item.precioUnitario.times(item.cantidad);
    for (const promo of vigentes) {
      if (!this.aplicaA(promo, item.productoId, item.categoriaId)) continue;
      let d = this.descuentoDe(promo, item, contado);
      if (d.gt(bruto)) d = bruto; // nunca más que el valor de la línea
      if (d.gt(mejor.descuento)) {
        mejor = { descuento: d, promo: { id: promo.id, nombre: promo.nombre, tipo: promo.tipo } };
      }
    }
    return mejor;
  }

  /** Preview para el POS: descuentos por ítem (con nombre de la promo). */
  async aplicar(items: { productoId: string; cantidad: number; precioUnitario: number }[], contado: boolean) {
    const vigentes = await this.vigentes();
    // categorías de los productos (para promos por categoría)
    const productos = await this.prisma.producto.findMany({
      where: { id: { in: items.map((i) => i.productoId) } },
      select: { id: true, categoriaId: true },
    });
    const catDe = new Map(productos.map((p) => [p.id, p.categoriaId]));

    let totalDescuento = new Decimal(0);
    const resultado = items.map((it, index) => {
      const r = this.descuentoLinea(
        vigentes,
        {
          productoId: it.productoId,
          categoriaId: catDe.get(it.productoId) ?? null,
          cantidad: new Decimal(it.cantidad),
          precioUnitario: new Decimal(it.precioUnitario),
        },
        contado,
      );
      totalDescuento = totalDescuento.plus(r.descuento);
      return {
        index,
        productoId: it.productoId,
        descuento: r.descuento.toDecimalPlaces(2).toNumber(),
        promo: r.promo ?? null,
      };
    });
    return { contado, totalDescuento: totalDescuento.toDecimalPlaces(2).toNumber(), items: resultado };
  }

  // ──────────────────────────── CRUD ────────────────────────────

  async crear(dto: CrearPromocionDto) {
    const desde = new Date(dto.vigenteDesde);
    const hasta = new Date(dto.vigenteHasta);
    if (hasta < desde) throw new BadRequestException('vigenteHasta debe ser posterior a vigenteDesde');
    this.validarParametros(dto);

    const targets = [
      ...(dto.productoIds ?? []).map((productoId) => ({ productoId })),
      ...(dto.categoriaIds ?? []).map((categoriaId) => ({ categoriaId })),
    ];

    return this.prisma.promocion.create({
      data: {
        nombre: dto.nombre,
        tipo: dto.tipo,
        cantidadMinima: dto.cantidadMinima != null ? new Prisma.Decimal(dto.cantidadMinima) : null,
        cantidadPaga: dto.cantidadPaga != null ? new Prisma.Decimal(dto.cantidadPaga) : null,
        porcentaje: dto.porcentaje != null ? new Prisma.Decimal(dto.porcentaje) : null,
        diasProntoPago: dto.diasProntoPago ?? null,
        vigenteDesde: desde,
        vigenteHasta: hasta,
        productos: targets.length ? { create: targets } : undefined,
      },
      include: { productos: true },
    });
  }

  private validarParametros(dto: CrearPromocionDto) {
    const requierePct: TipoPromocion[] = [
      TipoPromocion.DESCUENTO,
      TipoPromocion.PRONTO_PAGO,
      TipoPromocion.VOLUMEN,
    ];
    if (requierePct.includes(dto.tipo) && (dto.porcentaje == null || dto.porcentaje <= 0)) {
      throw new BadRequestException(`El tipo ${dto.tipo} requiere un porcentaje > 0`);
    }
    if (dto.tipo === TipoPromocion.VOLUMEN && (dto.cantidadMinima == null || dto.cantidadMinima <= 0)) {
      throw new BadRequestException('VOLUMEN requiere cantidadMinima > 0');
    }
    if (dto.tipo === TipoPromocion.NXM) {
      if (dto.cantidadMinima == null || dto.cantidadPaga == null || dto.cantidadPaga >= dto.cantidadMinima) {
        throw new BadRequestException('NXM requiere cantidadMinima (N) > cantidadPaga (M), ambas > 0');
      }
    }
  }

  async listar() {
    const promos = await this.prisma.promocion.findMany({
      include: { productos: { include: { producto: { select: { nombre: true } }, categoria: { select: { nombre: true } } } } },
      orderBy: { creadoEn: 'desc' },
    });
    const ahora = new Date();
    return promos.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      tipo: p.tipo,
      porcentaje: p.porcentaje ? Number(p.porcentaje) : null,
      cantidadMinima: p.cantidadMinima ? Number(p.cantidadMinima) : null,
      cantidadPaga: p.cantidadPaga ? Number(p.cantidadPaga) : null,
      vigenteDesde: p.vigenteDesde,
      vigenteHasta: p.vigenteHasta,
      activa: p.activa,
      vigente: p.activa && p.vigenteDesde <= ahora && p.vigenteHasta >= ahora,
      objetivo:
        p.productos.length === 0
          ? 'Todos los productos'
          : p.productos
              .map((t) => t.producto?.nombre ?? (t.categoria ? `Cat: ${t.categoria.nombre}` : ''))
              .filter(Boolean)
              .join(', '),
    }));
  }

  async cambiarEstado(id: string, activa: boolean) {
    return this.prisma.promocion.update({ where: { id }, data: { activa } });
  }
}
