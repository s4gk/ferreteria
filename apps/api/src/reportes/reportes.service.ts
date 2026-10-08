import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** Convierte los strings del query a un rango [desde, hasta] usable. */
function rango(desde?: string, hasta?: string): { desde: Date; hasta: Date } {
  const h = hasta ? new Date(hasta) : new Date();
  // fin del día para incluir todo `hasta`.
  h.setHours(23, 59, 59, 999);
  const d = desde ? new Date(desde) : new Date(h.getTime() - 29 * 24 * 3600 * 1000);
  d.setHours(0, 0, 0, 0);
  return { desde: d, hasta: h };
}

const n = (v: unknown): number => Number(v ?? 0);

@Injectable()
export class ReportesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Ventas del período: serie diaria, totales y mezcla por método de pago.
   *
   * Las cifras son NETAS de devoluciones: una nota crédito del período se resta
   * del día en que se emitió. Sin esto las ventas y el margen quedaban inflados
   * (la mercancía volvía al inventario pero seguía contada como vendida).
   */
  async ventas(qDesde?: string, qHasta?: string) {
    const { desde, hasta } = rango(qDesde, qHasta);

    const serie = await this.prisma.$queryRaw<
      { dia: Date; bruto: number; devuelto: number; tickets: number }[]
    >`
      WITH v AS (
        SELECT date_trunc('day', creado_en) AS dia,
               SUM(total)::float8 AS bruto,
               COUNT(*)::int AS tickets
        FROM factura
        WHERE estado::text <> 'ANULADA' AND creado_en BETWEEN ${desde} AND ${hasta}
        GROUP BY dia
      ), d AS (
        SELECT date_trunc('day', creado_en) AS dia,
               SUM(total)::float8 AS devuelto
        FROM devolucion
        WHERE creado_en BETWEEN ${desde} AND ${hasta}
        GROUP BY dia
      )
      SELECT COALESCE(v.dia, d.dia) AS dia,
             COALESCE(v.bruto, 0)::float8 AS bruto,
             COALESCE(d.devuelto, 0)::float8 AS devuelto,
             COALESCE(v.tickets, 0)::int AS tickets
      FROM v FULL OUTER JOIN d ON d.dia = v.dia
      ORDER BY dia`;

    const tot = await this.prisma.$queryRaw<
      { ventas: number; tickets: number; subtotal: number; impuestos: number }[]
    >`
      SELECT COALESCE(SUM(total),0)::float8 AS ventas,
             COUNT(*)::int AS tickets,
             COALESCE(SUM(subtotal),0)::float8 AS subtotal,
             COALESCE(SUM(impuesto_total),0)::float8 AS impuestos
      FROM factura
      WHERE estado::text <> 'ANULADA' AND creado_en BETWEEN ${desde} AND ${hasta}`;

    const dev = await this.prisma.$queryRaw<{ total: number; notas: number }[]>`
      SELECT COALESCE(SUM(total),0)::float8 AS total, COUNT(*)::int AS notas
      FROM devolucion
      WHERE creado_en BETWEEN ${desde} AND ${hasta}`;

    const metodos = await this.prisma.$queryRaw<{ metodo: string; monto: number }[]>`
      SELECT pl.metodo::text AS metodo, SUM(pl.monto)::float8 AS monto
      FROM pago_linea pl
      JOIN factura f ON f.id = pl.factura_id
      WHERE f.estado::text <> 'ANULADA' AND f.creado_en BETWEEN ${desde} AND ${hasta}
      GROUP BY pl.metodo ORDER BY monto DESC`;

    const t = tot[0] ?? { ventas: 0, tickets: 0, subtotal: 0, impuestos: 0 };
    const d = dev[0] ?? { total: 0, notas: 0 };
    const brutas = n(t.ventas);
    const devoluciones = n(d.total);
    const netas = brutas - devoluciones;
    return {
      rango: { desde, hasta },
      totales: {
        ventas: netas,
        ventasBrutas: brutas,
        devoluciones,
        notasCredito: n(d.notas),
        tickets: n(t.tickets),
        ticketPromedio: t.tickets ? netas / n(t.tickets) : 0,
        subtotal: n(t.subtotal),
        impuestos: n(t.impuestos),
      },
      serie: serie.map((s) => ({
        dia: s.dia,
        total: n(s.bruto) - n(s.devuelto),
        bruto: n(s.bruto),
        devuelto: n(s.devuelto),
        tickets: n(s.tickets),
      })),
      metodos: metodos.map((m) => ({ metodo: m.metodo, monto: n(m.monto) })),
    };
  }

  /**
   * Rentabilidad por producto: ingreso vs costo (snapshot de la venta), NETO de
   * devoluciones. Se cuentan las notas crédito emitidas dentro del período,
   * aunque la factura original sea anterior (por eso la condición incluye las
   * líneas con devolución además de las facturadas en el rango).
   */
  async margen(qDesde?: string, qHasta?: string, limit = 50) {
    const { desde, hasta } = rango(qDesde, qHasta);

    const filas = await this.prisma.$queryRaw<
      { producto_id: string; sku: string; nombre: string; unidades: number; ingreso: number; costo: number }[]
    >`
      WITH dev AS (
        SELECT dl.factura_linea_id, SUM(dl.cantidad)::numeric AS cant
        FROM devolucion_linea dl
        JOIN devolucion d ON d.id = dl.devolucion_id
        WHERE d.creado_en BETWEEN ${desde} AND ${hasta}
        GROUP BY dl.factura_linea_id
      )
      SELECT * FROM (
        SELECT fl.producto_id, p.sku, p.nombre,
               SUM(CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN fl.cantidad_base ELSE 0 END
                   - COALESCE(dev.cant, 0))::float8 AS unidades,
               SUM(CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN fl.subtotal ELSE 0 END
                   - COALESCE(dev.cant, 0) * (fl.subtotal / NULLIF(fl.cantidad_base, 0)))::float8 AS ingreso,
               SUM((CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN fl.cantidad_base ELSE 0 END
                   - COALESCE(dev.cant, 0)) * fl.costo_unitario)::float8 AS costo
        FROM factura_linea fl
        JOIN factura f ON f.id = fl.factura_id
        JOIN producto p ON p.id = fl.producto_id
        LEFT JOIN dev ON dev.factura_linea_id = fl.id
        WHERE f.estado::text <> 'ANULADA'
          AND (f.creado_en BETWEEN ${desde} AND ${hasta} OR dev.cant IS NOT NULL)
        GROUP BY fl.producto_id, p.sku, p.nombre
      ) x
      ORDER BY (x.ingreso - x.costo) DESC
      LIMIT ${limit}`;

    const items = filas.map((r) => {
      const ingreso = n(r.ingreso);
      const costo = n(r.costo);
      const margen = ingreso - costo;
      return {
        productoId: r.producto_id,
        sku: r.sku,
        nombre: r.nombre,
        unidades: n(r.unidades),
        ingreso,
        costo,
        margen,
        margenPct: ingreso ? (margen / ingreso) * 100 : 0,
      };
    });

    const glob = await this.prisma.$queryRaw<{ ingreso: number; costo: number }[]>`
      WITH dev AS (
        SELECT dl.factura_linea_id, SUM(dl.cantidad)::numeric AS cant
        FROM devolucion_linea dl
        JOIN devolucion d ON d.id = dl.devolucion_id
        WHERE d.creado_en BETWEEN ${desde} AND ${hasta}
        GROUP BY dl.factura_linea_id
      )
      SELECT COALESCE(SUM(CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN fl.subtotal ELSE 0 END
                       - COALESCE(dev.cant, 0) * (fl.subtotal / NULLIF(fl.cantidad_base, 0))), 0)::float8 AS ingreso,
             COALESCE(SUM((CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN fl.cantidad_base ELSE 0 END
                       - COALESCE(dev.cant, 0)) * fl.costo_unitario), 0)::float8 AS costo
      FROM factura_linea fl
      JOIN factura f ON f.id = fl.factura_id
      LEFT JOIN dev ON dev.factura_linea_id = fl.id
      WHERE f.estado::text <> 'ANULADA'
        AND (f.creado_en BETWEEN ${desde} AND ${hasta} OR dev.cant IS NOT NULL)`;
    const g = glob[0] ?? { ingreso: 0, costo: 0 };
    const ingreso = n(g.ingreso);
    const costo = n(g.costo);

    return {
      rango: { desde, hasta },
      totales: { ingreso, costo, margen: ingreso - costo, margenPct: ingreso ? ((ingreso - costo) / ingreso) * 100 : 0 },
      items,
    };
  }

  /** Productos más vendidos por unidades e ingreso, neto de devoluciones. */
  async topProductos(qDesde?: string, qHasta?: string, limit = 20) {
    const { desde, hasta } = rango(qDesde, qHasta);
    const filas = await this.prisma.$queryRaw<
      { producto_id: string; sku: string; nombre: string; unidades: number; ingreso: number; tickets: number }[]
    >`
      WITH dev AS (
        SELECT dl.factura_linea_id, SUM(dl.cantidad)::numeric AS cant
        FROM devolucion_linea dl
        JOIN devolucion d ON d.id = dl.devolucion_id
        WHERE d.creado_en BETWEEN ${desde} AND ${hasta}
        GROUP BY dl.factura_linea_id
      )
      SELECT fl.producto_id, p.sku, p.nombre,
             SUM(CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN fl.cantidad_base ELSE 0 END
                 - COALESCE(dev.cant, 0))::float8 AS unidades,
             SUM(CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN fl.subtotal ELSE 0 END
                 - COALESCE(dev.cant, 0) * (fl.subtotal / NULLIF(fl.cantidad_base, 0)))::float8 AS ingreso,
             COUNT(DISTINCT CASE WHEN f.creado_en BETWEEN ${desde} AND ${hasta} THEN f.id END)::int AS tickets
      FROM factura_linea fl
      JOIN factura f ON f.id = fl.factura_id
      JOIN producto p ON p.id = fl.producto_id
      LEFT JOIN dev ON dev.factura_linea_id = fl.id
      WHERE f.estado::text <> 'ANULADA'
        AND (f.creado_en BETWEEN ${desde} AND ${hasta} OR dev.cant IS NOT NULL)
      GROUP BY fl.producto_id, p.sku, p.nombre
      ORDER BY ingreso DESC
      LIMIT ${limit}`;
    return {
      rango: { desde, hasta },
      items: filas.map((r) => ({
        productoId: r.producto_id,
        sku: r.sku,
        nombre: r.nombre,
        unidades: n(r.unidades),
        ingreso: n(r.ingreso),
        tickets: n(r.tickets),
      })),
    };
  }

  /** Cartera (CxC): saldo por tramo de antigüedad + principales deudores. */
  async cartera() {
    const buckets = await this.prisma.$queryRaw<
      { tramo: string; saldo: number; cuentas: number }[]
    >`
      SELECT CASE
               WHEN fecha_vencimiento >= now() THEN 'corriente'
               WHEN now() - fecha_vencimiento <= interval '30 days' THEN '1-30'
               WHEN now() - fecha_vencimiento <= interval '60 days' THEN '31-60'
               WHEN now() - fecha_vencimiento <= interval '90 days' THEN '61-90'
               ELSE '90+'
             END AS tramo,
             SUM(saldo)::float8 AS saldo,
             COUNT(*)::int AS cuentas
      FROM cuenta_por_cobrar
      WHERE estado::text <> 'PAGADA' AND estado::text <> 'ANULADA' AND saldo > 0
      GROUP BY tramo`;

    const orden = ['corriente', '1-30', '31-60', '61-90', '90+'];
    const porTramo = orden.map((tramo) => {
      const b = buckets.find((x) => x.tramo === tramo);
      return { tramo, saldo: n(b?.saldo), cuentas: n(b?.cuentas) };
    });
    const totalCartera = porTramo.reduce((a, b) => a + b.saldo, 0);
    const vencido = porTramo.filter((b) => b.tramo !== 'corriente').reduce((a, b) => a + b.saldo, 0);

    const deudores = await this.prisma.$queryRaw<
      { tercero_id: string; nombre: string; documento: string; saldo: number; cuentas: number }[]
    >`
      SELECT t.id AS tercero_id, t.nombre, t.documento,
             SUM(c.saldo)::float8 AS saldo,
             COUNT(*)::int AS cuentas
      FROM cuenta_por_cobrar c
      JOIN tercero t ON t.id = c.tercero_id
      WHERE c.estado::text <> 'PAGADA' AND c.estado::text <> 'ANULADA' AND c.saldo > 0
      GROUP BY t.id, t.nombre, t.documento
      ORDER BY saldo DESC
      LIMIT 20`;

    return {
      totales: { total: totalCartera, vencido, corriente: totalCartera - vencido },
      porTramo,
      deudores: deudores.map((d) => ({
        terceroId: d.tercero_id,
        nombre: d.nombre,
        documento: d.documento,
        saldo: n(d.saldo),
        cuentas: n(d.cuentas),
      })),
    };
  }
}
