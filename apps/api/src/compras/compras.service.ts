import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  EstadoCxP,
  EstadoOrdenCompra,
  EstadoSerie,
  MetodoPago,
  Prisma,
  TipoMovimiento,
} from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { KardexService } from '../inventario/kardex.service';
import {
  CrearOrdenCompraDto,
  LineaRecepcionDto,
  PagarCxpDto,
  RecibirDto,
} from './dto/compras.dto';

const DIAS_CXP_DEFAULT = 30;

/**
 * Compras y recepciones (RF-COM). Una orden de compra puede recibirse en varias
 * entregas (parcial / backorder, RF-COM-04). Cada recepción postea una ENTRADA al
 * kardex (que recalcula el costo promedio ponderado, RF-COM-02) y, si la compra es
 * a crédito, genera la cuenta por pagar (RF-COM-03). El flete/descuento se prorratea
 * al costo (default §5: fletes/descuentos SÍ al costo promedio).
 */
@Injectable()
export class ComprasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kardex: KardexService,
  ) {}

  // ─────────────────────────── Órdenes de compra ───────────────────────────

  async crearOrden(dto: CrearOrdenCompraDto) {
    const proveedor = await this.prisma.tercero.findUnique({ where: { id: dto.proveedorId } });
    if (!proveedor) throw new NotFoundException('Proveedor no encontrado');
    const bodega = await this.prisma.bodega.findUnique({ where: { id: dto.bodegaId } });
    if (!bodega) throw new NotFoundException('Bodega no encontrada');

    // Valida productos y UDMs de cada línea.
    let total = new Decimal(0);
    for (const l of dto.lineas) {
      const udm = await this.prisma.productoUdm.findUnique({
        where: { productoId_udmId: { productoId: l.productoId, udmId: l.udmId } },
      });
      if (!udm) throw new BadRequestException('UDM no válida para el producto en la orden');
      total = total.plus(new Decimal(l.cantidad).times(l.costoUnitario));
    }

    const count = await this.prisma.ordenCompra.count();
    const numero = `OC-${String(count + 1).padStart(6, '0')}`;

    return this.prisma.ordenCompra.create({
      data: {
        numero,
        proveedorId: dto.proveedorId,
        bodegaId: dto.bodegaId,
        estado: EstadoOrdenCompra.EMITIDA,
        total: total.toFixed(2),
        lineas: {
          create: dto.lineas.map((l) => ({
            productoId: l.productoId,
            udmId: l.udmId,
            cantidad: new Decimal(l.cantidad).toFixed(4),
            costoUnitario: new Decimal(l.costoUnitario).toFixed(4),
          })),
        },
      },
      include: { proveedor: { select: { nombre: true } }, lineas: true },
    });
  }

  async listarOrdenes() {
    const ordenes = await this.prisma.ordenCompra.findMany({
      include: {
        proveedor: { select: { nombre: true } },
        lineas: { select: { cantidad: true, cantidadRecibida: true } },
        _count: { select: { lineas: true, recepciones: true } },
      },
      orderBy: { creadoEn: 'desc' },
      take: 100,
    });
    return ordenes.map((o) => {
      const pedido = o.lineas.reduce((a, l) => a.plus(l.cantidad.toString()), new Decimal(0));
      const recibido = o.lineas.reduce((a, l) => a.plus(l.cantidadRecibida.toString()), new Decimal(0));
      const avance = pedido.isZero() ? 0 : recibido.div(pedido).times(100).toDecimalPlaces(0).toNumber();
      return {
        id: o.id,
        numero: o.numero,
        proveedor: o.proveedor.nombre,
        estado: o.estado,
        total: o.total.toString(),
        items: o._count.lineas,
        recepciones: o._count.recepciones,
        avance,
        creadoEn: o.creadoEn,
      };
    });
  }

  async obtenerOrden(id: string) {
    const o = await this.prisma.ordenCompra.findUnique({
      where: { id },
      include: {
        proveedor: { select: { id: true, nombre: true, documento: true } },
        lineas: {
          include: {
            producto: { select: { sku: true, nombre: true, manejaLote: true, manejaSerie: true } },
          },
        },
        recepciones: { orderBy: { creadoEn: 'desc' } },
        cxp: true,
      },
    });
    if (!o) throw new NotFoundException('Orden de compra no encontrada');
    // OrdenCompraLinea guarda solo udmId (sin relación); resolvemos el código en lote.
    const udms = await this.prisma.unidadMedida.findMany({
      where: { id: { in: o.lineas.map((l) => l.udmId) } },
      select: { id: true, codigo: true },
    });
    const codigoUdm = new Map(udms.map((u) => [u.id, u.codigo]));

    // Lotes ya existentes de los productos con trazabilidad: al recibir, el
    // bodeguero normalmente suma a un lote que ya conoce o abre uno nuevo.
    const conLote = o.lineas.filter((l) => l.producto.manejaLote).map((l) => l.productoId);
    const lotes = conLote.length
      ? await this.prisma.lote.findMany({
          where: { productoId: { in: conLote } },
          select: { id: true, productoId: true, codigo: true, fechaVencimiento: true },
          orderBy: [{ fechaVencimiento: 'asc' }, { creadoEn: 'desc' }],
        })
      : [];

    return {
      ...o,
      lineas: o.lineas.map((l) => ({
        id: l.id,
        productoId: l.productoId,
        sku: l.producto.sku,
        nombre: l.producto.nombre,
        manejaLote: l.producto.manejaLote,
        manejaSerie: l.producto.manejaSerie,
        lotes: lotes.filter((x) => x.productoId === l.productoId),
        udmId: l.udmId,
        udm: codigoUdm.get(l.udmId) ?? '',
        cantidad: l.cantidad.toString(),
        cantidadRecibida: l.cantidadRecibida.toString(),
        pendiente: new Decimal(l.cantidad.toString()).minus(l.cantidadRecibida.toString()).toString(),
        costoUnitario: l.costoUnitario.toString(),
      })),
    };
  }

  // ─────────────────────────── Recepción ───────────────────────────

  async recibir(ordenId: string, dto: RecibirDto, usuarioId?: string) {
    const orden = await this.prisma.ordenCompra.findUnique({
      where: { id: ordenId },
      include: { lineas: true },
    });
    if (!orden) throw new NotFoundException('Orden de compra no encontrada');
    if (orden.estado === EstadoOrdenCompra.ANULADA) {
      throw new BadRequestException('La orden está anulada');
    }
    if (orden.estado === EstadoOrdenCompra.RECIBIDA) {
      throw new BadRequestException('La orden ya fue recibida por completo');
    }

    // ── Validar y preparar cada línea recibida (sin escribir aún) ──
    interface Prep {
      ordenLineaId: string;
      productoId: string;
      cantidadUdm: Decimal; // en UDM de la orden
      cantidadBase: Decimal; // en UDM base (kardex)
      valorBruto: Decimal; // cantidadUdm * costoUnitarioUdm
      /** Lote existente al que entra la mercancía. */
      loteId?: string;
      /** Lote nuevo que se abre con esta entrega. */
      loteNuevo?: { codigo: string; fechaVencimiento?: Date };
      /** Números de serie recibidos (uno por unidad base). */
      serieNumeros?: string[];
    }

    const productos = await this.prisma.producto.findMany({
      where: { id: { in: orden.lineas.map((l) => l.productoId) } },
      select: { id: true, nombre: true, manejaLote: true, manejaSerie: true },
    });
    const productoDe = new Map(productos.map((p) => [p.id, p]));

    const preps: Prep[] = [];
    for (const rl of dto.lineas) {
      const ordenLinea = orden.lineas.find((l) => l.id === rl.ordenCompraLineaId);
      if (!ordenLinea) throw new BadRequestException('Línea de recepción no pertenece a la orden');

      const cantidad = new Decimal(rl.cantidad);
      const pedida = new Decimal(ordenLinea.cantidad.toString());
      const yaRecibida = new Decimal(ordenLinea.cantidadRecibida.toString());
      const pendiente = pedida.minus(yaRecibida);
      if (cantidad.greaterThan(pendiente)) {
        throw new BadRequestException(
          `Recepción excede lo pendiente en la línea: pendiente ${pendiente.toString()}, recibe ${cantidad.toString()}`,
        );
      }

      const udm = await this.prisma.productoUdm.findUnique({
        where: { productoId_udmId: { productoId: ordenLinea.productoId, udmId: ordenLinea.udmId } },
      });
      const factor = new Decimal(udm?.factor.toString() ?? 1);
      const cantidadBase = cantidad.times(factor);

      const producto = productoDe.get(ordenLinea.productoId)!;
      const traza = await this.validarTrazabilidad(producto, rl, cantidadBase);

      preps.push({
        ordenLineaId: ordenLinea.id,
        productoId: ordenLinea.productoId,
        cantidadUdm: cantidad,
        cantidadBase,
        valorBruto: cantidad.times(ordenLinea.costoUnitario.toString()),
        ...traza,
      });
    }

    const flete = new Decimal(dto.flete ?? 0);
    const descuento = new Decimal(dto.descuento ?? 0);
    const bruto = preps.reduce((a, p) => a.plus(p.valorBruto), new Decimal(0));
    if (descuento.greaterThan(bruto)) {
      throw new BadRequestException('El descuento supera el valor de la recepción');
    }
    // Prorrateo flete/descuento al costo (default §5). Factor de ajuste sobre el bruto.
    const neto = bruto.plus(flete).minus(descuento);
    const ajuste = bruto.isZero() ? new Decimal(1) : neto.div(bruto);

    const { recepcionId, cxpId } = await this.prisma.$transaction(async (tx) => {
      const recepcion = await tx.recepcion.create({
        data: {
          ordenCompraId: orden.id,
          bodegaId: orden.bodegaId,
          flete: flete.toFixed(2),
          descuento: descuento.toFixed(2),
        },
      });

      for (const p of preps) {
        // Costo por unidad base, ya con flete/descuento prorrateado.
        const costoBaseUnitario = p.cantidadBase.isZero()
          ? new Decimal(0)
          : p.valorBruto.times(ajuste).div(p.cantidadBase);

        // El lote entra con la mercancía: si es nuevo se abre aquí, y si el
        // proveedor repite un código que ya existe se suma al mismo lote (no
        // se duplica) actualizando el vencimiento si viene informado.
        let loteId = p.loteId;
        if (p.loteNuevo) {
          const existente = await tx.lote.findUnique({
            where: { productoId_codigo: { productoId: p.productoId, codigo: p.loteNuevo.codigo } },
          });
          if (existente) {
            loteId = existente.id;
            if (p.loteNuevo.fechaVencimiento) {
              await tx.lote.update({
                where: { id: existente.id },
                data: { fechaVencimiento: p.loteNuevo.fechaVencimiento },
              });
            }
          } else {
            const creado = await tx.lote.create({
              data: {
                productoId: p.productoId,
                codigo: p.loteNuevo.codigo,
                fechaVencimiento: p.loteNuevo.fechaVencimiento,
              },
            });
            loteId = creado.id;
          }
        }

        // ENTRADA al kardex → recalcula costo promedio ponderado (RF-COM-02).
        if (p.serieNumeros?.length) {
          // Con series, cada unidad se registra por separado (igual que en la
          // venta): así el conteo de series y el saldo cuentan siempre lo mismo.
          for (const numero of p.serieNumeros) {
            const serie = await tx.serie.create({
              data: { productoId: p.productoId, numeroserie: numero, estado: EstadoSerie.DISPONIBLE },
            });
            await this.kardex.registrar(
              {
                productoId: p.productoId,
                bodegaId: orden.bodegaId,
                serieId: serie.id,
                loteId,
                tipo: TipoMovimiento.ENTRADA,
                cantidad: 1,
                costoUnitario: costoBaseUnitario,
                refTipo: 'RECEPCION',
                refId: recepcion.id,
                usuarioId,
              },
              tx,
            );
          }
        } else {
          await this.kardex.registrar(
            {
              productoId: p.productoId,
              bodegaId: orden.bodegaId,
              loteId,
              tipo: TipoMovimiento.ENTRADA,
              cantidad: p.cantidadBase,
              costoUnitario: costoBaseUnitario,
              refTipo: 'RECEPCION',
              refId: recepcion.id,
              usuarioId,
            },
            tx,
          );
        }

        await tx.recepcionLinea.create({
          data: {
            recepcionId: recepcion.id,
            productoId: p.productoId,
            loteId,
            cantidad: p.cantidadBase.toFixed(4),
            costoUnitario: costoBaseUnitario.toFixed(4),
          },
        });

        await tx.ordenCompraLinea.update({
          where: { id: p.ordenLineaId },
          data: { cantidadRecibida: { increment: new Prisma.Decimal(p.cantidadUdm.toFixed(4)) } },
        });
      }

      // Estado de la orden: RECIBIDA si todo llegó, PARCIAL si falta.
      const lineasActualizadas = await tx.ordenCompraLinea.findMany({
        where: { ordenCompraId: orden.id },
      });
      const completa = lineasActualizadas.every((l) =>
        new Decimal(l.cantidadRecibida.toString()).greaterThanOrEqualTo(l.cantidad.toString()),
      );
      await tx.ordenCompra.update({
        where: { id: orden.id },
        data: { estado: completa ? EstadoOrdenCompra.RECIBIDA : EstadoOrdenCompra.PARCIAL },
      });

      // Cuenta por pagar por el valor neto recibido (RF-COM-03).
      let cxpId: string | null = null;
      if (dto.generarCxP && neto.greaterThan(0)) {
        const dias = dto.diasCredito ?? DIAS_CXP_DEFAULT;
        const vencimiento = new Date();
        vencimiento.setDate(vencimiento.getDate() + dias);
        const cxp = await tx.cuentaPorPagar.create({
          data: {
            ordenCompraId: orden.id,
            terceroId: orden.proveedorId,
            monto: neto.toFixed(2),
            saldo: neto.toFixed(2),
            fechaVencimiento: vencimiento,
          },
        });
        cxpId = cxp.id;
      }

      return { recepcionId: recepcion.id, cxpId };
    });

    return {
      recepcionId,
      cxpId,
      neto: neto.toFixed(2),
      estadoOrden: (await this.prisma.ordenCompra.findUnique({ where: { id: orden.id } }))?.estado,
    };
  }

  /**
   * Trazabilidad de lo que llega. Un producto que maneja lote o serie no puede
   * entrar "anónimo": si se recibe sin registrar el lote, el FEFO de la venta no
   * tiene de dónde despachar y la trazabilidad queda rota desde el origen.
   */
  private async validarTrazabilidad(
    producto: { id: string; nombre: string; manejaLote: boolean; manejaSerie: boolean },
    rl: LineaRecepcionDto,
    cantidadBase: Decimal,
  ): Promise<{ loteId?: string; loteNuevo?: { codigo: string; fechaVencimiento?: Date }; serieNumeros?: string[] }> {
    const resultado: {
      loteId?: string;
      loteNuevo?: { codigo: string; fechaVencimiento?: Date };
      serieNumeros?: string[];
    } = {};

    if (!producto.manejaLote && (rl.loteId || rl.lote)) {
      throw new BadRequestException(`${producto.nombre} no maneja lotes; no se puede indicar uno`);
    }
    if (producto.manejaLote) {
      if (rl.loteId) {
        const lote = await this.prisma.lote.findUnique({ where: { id: rl.loteId } });
        if (!lote || lote.productoId !== producto.id) {
          throw new BadRequestException(`El lote indicado no es de ${producto.nombre}`);
        }
        resultado.loteId = lote.id;
      } else if (rl.lote?.codigo?.trim()) {
        resultado.loteNuevo = {
          codigo: rl.lote.codigo.trim(),
          fechaVencimiento: rl.lote.fechaVencimiento ? new Date(rl.lote.fechaVencimiento) : undefined,
        };
      } else {
        throw new BadRequestException(
          `${producto.nombre} maneja lotes: indica a qué lote entra la mercancía (código y vencimiento, o un lote existente)`,
        );
      }
    }

    if (!producto.manejaSerie && rl.serieNumeros?.length) {
      throw new BadRequestException(`${producto.nombre} no maneja series; no se pueden indicar`);
    }
    if (producto.manejaSerie) {
      if (!cantidadBase.isInteger()) {
        throw new BadRequestException(
          `${producto.nombre} se cuenta por unidades: no se pueden recibir ${cantidadBase.toString()}`,
        );
      }
      const numeros = (rl.serieNumeros ?? []).map((n) => n.trim()).filter(Boolean);
      if (numeros.length !== cantidadBase.toNumber()) {
        throw new BadRequestException(
          `Registra los ${cantidadBase.toString()} números de serie de ${producto.nombre} (recibí ${numeros.length})`,
        );
      }
      const repetidos = [...new Set(numeros.filter((n, i) => numeros.indexOf(n) !== i))];
      if (repetidos.length) {
        throw new BadRequestException(`Números de serie repetidos: ${repetidos.join(', ')}`);
      }
      const existentes = await this.prisma.serie.findMany({
        where: { productoId: producto.id, numeroserie: { in: numeros } },
        select: { numeroserie: true },
      });
      if (existentes.length) {
        throw new BadRequestException(
          `Estas series ya están registradas: ${existentes.map((s) => s.numeroserie).join(', ')}`,
        );
      }
      resultado.serieNumeros = numeros;
    }

    return resultado;
  }

  // ─────────────────────────── Cuentas por pagar ───────────────────────────

  async listarCxp() {
    const hoy = new Date();
    const cuentas = await this.prisma.cuentaPorPagar.findMany({
      include: {
        tercero: { select: { nombre: true, documento: true } },
        ordenCompra: { select: { numero: true } },
      },
      orderBy: { fechaVencimiento: 'asc' },
      take: 200,
    });
    return cuentas.map((c) => {
      const diasVencido = Math.floor(
        (hoy.getTime() - c.fechaVencimiento.getTime()) / (1000 * 60 * 60 * 24),
      );
      return {
        id: c.id,
        proveedor: c.tercero.nombre,
        documento: c.tercero.documento,
        ordenCompra: c.ordenCompra?.numero ?? null,
        monto: c.monto.toString(),
        saldo: c.saldo.toString(),
        estado: c.estado,
        fechaVencimiento: c.fechaVencimiento,
        diasVencido: diasVencido > 0 ? diasVencido : 0,
      };
    });
  }

  async pagarCxp(cxpId: string, dto: PagarCxpDto) {
    const cxp = await this.prisma.cuentaPorPagar.findUnique({ where: { id: cxpId } });
    if (!cxp) throw new NotFoundException('Cuenta por pagar no encontrada');
    if (cxp.estado === EstadoCxP.PAGADA) throw new BadRequestException('La cuenta ya está pagada');
    if (cxp.estado === EstadoCxP.ANULADA) throw new BadRequestException('La cuenta está anulada');

    const saldo = new Decimal(cxp.saldo.toString());
    const monto = new Decimal(dto.monto);
    if (monto.greaterThan(saldo)) {
      throw new BadRequestException(`El pago (${monto.toString()}) supera el saldo (${saldo.toString()})`);
    }

    const nuevoSaldo = saldo.minus(monto);
    const estado = nuevoSaldo.isZero() ? EstadoCxP.PAGADA : EstadoCxP.PARCIAL;

    await this.prisma.$transaction(async (tx) => {
      await tx.pagoProveedor.create({
        data: {
          cxpId: cxp.id,
          monto: monto.toFixed(2),
          metodo: dto.metodo as MetodoPago,
          referencia: dto.referencia,
        },
      });
      await tx.cuentaPorPagar.update({
        where: { id: cxp.id },
        data: { saldo: nuevoSaldo.toFixed(2), estado },
      });
    });

    return { id: cxp.id, saldo: nuevoSaldo.toFixed(2), estado };
  }
}
