import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { CrearPedidoDto } from './dto/pedidos.dto';

/**
 * Pedidos / encargos: compromiso de entrega de productos a un cliente (backorder).
 * NO cobra ni descuenta stock; al entregarse se factura en el POS (venta con
 * pedidoId → suma lo entregado línea por línea y cierra el pedido cuando ya no
 * queda nada pendiente). Distinto de cotización (oferta de precio).
 *
 * La pantalla de pedidos vive de una pregunta que el pedido solo no responde:
 * «¿ya llegó lo que encargó el cliente?». Por eso el listado no devuelve solo el
 * estado guardado, sino el CRUCE con las existencias y con las órdenes de compra
 * pendientes: cuántas líneas se entregaron, cuántas se pueden entregar hoy y
 * cuántas siguen sin mercancía.
 */

/** Estado calculado de una línea, en orden de urgencia para el mostrador. */
export type EstadoLineaPedido = 'ENTREGADA' | 'LISTA' | 'PARCIAL' | 'FALTA' | 'ANULADA';

type LineaCalculada = {
  id: string;
  productoId: string;
  estado: EstadoLineaPedido;
  /** Pendiente por entregar, en la UDM de la línea. */
  pendiente: Decimal;
  /** De lo pendiente, cuánto hay hoy en bodega (en la UDM de la línea). */
  disponible: Decimal;
  /** Números de OC emitidas/parciales que traen este producto. */
  enCompra: string[];
};

/** Pedidos que todavía compiten por existencias. */
const VIVOS = ['ABIERTO', 'PARCIAL'] as const;
/** Órdenes de compra que todavía pueden traer mercancía. */
const OC_EN_CURSO = ['EMITIDA', 'PARCIAL'] as const;

const DIA_MS = 86_400_000;

@Injectable()
export class PedidosService {
  constructor(private readonly prisma: PrismaService) {}

  async crear(dto: CrearPedidoDto) {
    const tercero = await this.prisma.tercero.findUnique({ where: { id: dto.terceroId } });
    if (!tercero) throw new NotFoundException('Cliente no encontrado');

    const productos = await this.prisma.producto.count({
      where: { id: { in: dto.lineas.map((l) => l.productoId) } },
    });
    if (productos !== new Set(dto.lineas.map((l) => l.productoId)).size) {
      throw new BadRequestException('Algún producto del pedido no existe');
    }

    const count = await this.prisma.pedido.count();
    const numero = `PED-${String(count + 1).padStart(5, '0')}`;
    return this.prisma.pedido.create({
      data: {
        numero,
        terceroId: dto.terceroId,
        lineas: {
          create: dto.lineas.map((l) => ({
            productoId: l.productoId,
            udmId: l.udmId,
            cantidad: l.cantidad.toFixed(4),
          })),
        },
      },
      include: { tercero: { select: { nombre: true } }, lineas: true },
    });
  }

  async listar() {
    const pedidos = await this.prisma.pedido.findMany({
      orderBy: { creadoEn: 'desc' },
      take: 100,
      include: {
        tercero: { select: { nombre: true, documento: true, telefono: true } },
        lineas: {
          select: {
            id: true,
            productoId: true,
            udmId: true,
            cantidad: true,
            cantidadEntregada: true,
            producto: { select: { nombre: true, sku: true } },
          },
        },
      },
    });

    // El reparto de existencias es por orden de llegada: si dos clientes
    // encargaron lo mismo y solo llegó para uno, es del que lleva más esperando.
    // Sin esto, la lista prometería la misma unidad dos veces.
    const enOrden = [...pedidos].sort((a, b) => a.creadoEn.getTime() - b.creadoEn.getTime());
    const calculo = await this.calcular(enOrden);

    return pedidos.map((p) => {
      const lineas = p.lineas.map((l) => calculo.get(l.id)!);
      const resumen = this.resumir(lineas);
      return {
        id: p.id,
        numero: p.numero,
        cliente: p.tercero.nombre,
        documento: p.tercero.documento,
        telefono: p.tercero.telefono,
        estado: p.estado,
        creadoEn: p.creadoEn,
        dias: Math.floor((Date.now() - p.creadoEn.getTime()) / DIA_MS),
        items: p.lineas.length,
        ...resumen,
        // Aplanado solo para que el buscador de la pantalla encuentre por lo
        // encargado y no solo por número o cliente.
        productos: p.lineas.map((l) => `${l.producto.nombre} ${l.producto.sku}`).join(' '),
      };
    });
  }

  /** Detalle con líneas + producto/UDM, para recargar en el POS al entregar. */
  async obtener(id: string) {
    const p = await this.prisma.pedido.findUnique({
      where: { id },
      include: {
        tercero: { select: { id: true, nombre: true, documento: true, telefono: true, email: true } },
        lineas: {
          include: { producto: { include: { udms: { include: { udm: true } }, categoria: true } } },
        },
      },
    });
    if (!p) throw new NotFoundException('Pedido no encontrado');

    // Se calcula junto con los pedidos MÁS ANTIGUOS que comparten producto: si
    // no, el detalle diría «en bodega» para algo que la lista ya le asignó a
    // otro cliente que lleva esperando más tiempo.
    const productoIds = p.lineas.map((l) => l.productoId);
    const anteriores = await this.prisma.pedido.findMany({
      where: {
        id: { not: p.id },
        estado: { in: [...VIVOS] },
        creadoEn: { lte: p.creadoEn },
        lineas: { some: { productoId: { in: productoIds } } },
      },
      orderBy: { creadoEn: 'asc' },
      include: {
        lineas: { select: { id: true, productoId: true, udmId: true, cantidad: true, cantidadEntregada: true } },
      },
    });

    const calculo = await this.calcular([...anteriores, p]);
    const lineas = p.lineas.map((l) => {
      const c = calculo.get(l.id)!;
      const udm = l.producto.udms.find((u) => u.udm.id === l.udmId)?.udm;
      return {
        id: l.id,
        descripcion: l.producto.nombre,
        sku: l.producto.sku,
        udm: udm?.codigo ?? '',
        cantidad: l.cantidad.toString(),
        entregada: l.cantidadEntregada.toString(),
        pendiente: c.pendiente.toFixed(4),
        disponible: c.disponible.toFixed(4),
        estadoLinea: c.estado,
        enCompra: c.enCompra,
      };
    });

    return {
      ...p,
      resumen: {
        items: p.lineas.length,
        dias: Math.floor((Date.now() - p.creadoEn.getTime()) / DIA_MS),
        ...this.resumir(p.lineas.map((l) => calculo.get(l.id)!)),
        lineas,
      },
    };
  }

  /**
   * Anula un encargo que ya no se va a entregar. El pedido NO se borra: conserva
   * su número y su historia, igual que una cotización anulada.
   */
  async anular(id: string) {
    const p = await this.prisma.pedido.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Pedido no encontrado');
    if (p.estado === 'COMPLETADO') {
      throw new BadRequestException('El pedido ya fue entregado: no se puede anular');
    }
    if (p.estado === 'ANULADO') return p;
    return this.prisma.pedido.update({ where: { id }, data: { estado: 'ANULADO' } });
  }

  /* ───────────────────────── cálculo compartido ───────────────────────── */

  /**
   * Cruza las líneas de los pedidos dados contra existencias y órdenes de
   * compra. Los pedidos se consumen EN EL ORDEN EN QUE VIENEN: quien va primero
   * se queda con el stock disponible.
   */
  private async calcular(
    pedidos: Array<{
      estado: string;
      lineas: Array<{
        id: string;
        productoId: string;
        udmId: string;
        cantidad: Decimal | { toString(): string };
        cantidadEntregada: Decimal | { toString(): string };
      }>;
    }>,
  ): Promise<Map<string, LineaCalculada>> {
    const out = new Map<string, LineaCalculada>();

    // Un pedido cerrado no compite por existencias ni tiene nada pendiente. Se
    // resuelve aquí y no se le pregunta al inventario: los encargos que se
    // entregaron antes de que la entrega se llevara línea por línea tienen
    // `cantidadEntregada` en cero, y sin esto la pantalla los mostraría
    // reclamando stock que en realidad ya salió por la puerta.
    const cerrados = pedidos.filter((p) => p.estado === 'COMPLETADO' || p.estado === 'ANULADO');
    for (const p of cerrados) {
      for (const l of p.lineas) {
        out.set(l.id, {
          id: l.id,
          productoId: l.productoId,
          estado: p.estado === 'COMPLETADO' ? 'ENTREGADA' : 'ANULADA',
          pendiente: new Decimal(0),
          disponible: new Decimal(0),
          enCompra: [],
        });
      }
    }

    const lineas = pedidos.filter((p) => !cerrados.includes(p)).flatMap((p) => p.lineas);
    const productoIds = [...new Set(lineas.map((l) => l.productoId))];
    if (productoIds.length === 0) return out;

    const [saldos, factoresRaw, compras] = await Promise.all([
      // Existencias de TODAS las bodegas: el encargo se entrega desde donde haya,
      // y si toca traerlo de otra sede eso es un traslado, no un faltante.
      this.prisma.saldoInventario.groupBy({
        by: ['productoId'],
        where: { productoId: { in: productoIds } },
        _sum: { cantidad: true },
      }),
      this.prisma.productoUdm.findMany({
        where: { productoId: { in: productoIds } },
        select: { productoId: true, udmId: true, factor: true },
      }),
      this.prisma.ordenCompraLinea.findMany({
        where: {
          productoId: { in: productoIds },
          ordenCompra: { estado: { in: [...OC_EN_CURSO] } },
        },
        select: {
          productoId: true,
          cantidad: true,
          cantidadRecibida: true,
          ordenCompra: { select: { numero: true } },
        },
      }),
    ]);

    /** Existencias por producto, en UDM base. Se va gastando al repartir. */
    const stock = new Map<string, Decimal>(
      saldos.map((s) => [s.productoId, new Decimal(s._sum.cantidad?.toString() ?? '0')]),
    );
    /** Factor de conversión de cada (producto, UDM) a la UDM base. */
    const factores = new Map<string, Decimal>(
      factoresRaw.map((f) => [`${f.productoId}:${f.udmId}`, new Decimal(f.factor.toString())]),
    );
    /** OC en curso que todavía deben traer unidades de ese producto. */
    const enCompra = new Map<string, string[]>();
    for (const c of compras) {
      if (new Decimal(c.cantidadRecibida.toString()).greaterThanOrEqualTo(c.cantidad.toString())) continue;
      const previas = enCompra.get(c.productoId) ?? [];
      if (!previas.includes(c.ordenCompra.numero)) previas.push(c.ordenCompra.numero);
      enCompra.set(c.productoId, previas);
    }

    for (const l of lineas) {
      const factor = factores.get(`${l.productoId}:${l.udmId}`) ?? new Decimal(1);
      const pedida = new Decimal(l.cantidad.toString());
      const entregada = new Decimal(l.cantidadEntregada.toString());
      const pendiente = Decimal.max(pedida.minus(entregada), 0);

      if (pendiente.lessThanOrEqualTo(0)) {
        out.set(l.id, {
          id: l.id,
          productoId: l.productoId,
          estado: 'ENTREGADA',
          pendiente: new Decimal(0),
          disponible: new Decimal(0),
          enCompra: [],
        });
        continue;
      }

      const disponibleBase = stock.get(l.productoId) ?? new Decimal(0);
      const pendienteBase = pendiente.times(factor);
      const tomadoBase = Decimal.min(disponibleBase, pendienteBase);
      stock.set(l.productoId, disponibleBase.minus(tomadoBase));

      const disponible = factor.isZero() ? new Decimal(0) : tomadoBase.dividedBy(factor);
      const estado: EstadoLineaPedido = tomadoBase.greaterThanOrEqualTo(pendienteBase)
        ? 'LISTA'
        : tomadoBase.greaterThan(0)
          ? 'PARCIAL'
          : 'FALTA';

      out.set(l.id, {
        id: l.id,
        productoId: l.productoId,
        estado,
        pendiente,
        disponible,
        enCompra: estado === 'LISTA' ? [] : (enCompra.get(l.productoId) ?? []),
      });
    }

    return out;
  }

  /**
   * Cuenta de líneas por estado + las OC que faltan por llegar. Las líneas de un
   * pedido anulado no suman en ningún lado: no se entregaron ni están esperando.
   */
  private resumir(lineas: LineaCalculada[]) {
    const entregados = lineas.filter((l) => l.estado === 'ENTREGADA').length;
    const listos = lineas.filter((l) => l.estado === 'LISTA').length;
    const faltantes = lineas.filter((l) => l.estado === 'FALTA' || l.estado === 'PARCIAL').length;
    const enCompra = [...new Set(lineas.flatMap((l) => l.enCompra))];
    return { entregados, listos, faltantes, enCompra };
  }
}
