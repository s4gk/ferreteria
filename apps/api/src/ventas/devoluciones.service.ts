import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  EstadoCxC,
  EstadoDocumentoFiscal,
  EstadoTurnoCaja,
  MetodoPago,
  Prisma,
  TipoDocumentoFiscal,
  TipoMovimiento,
} from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { KardexService } from '../inventario/kardex.service';
import { LotesService } from '../inventario/lotes.service';
import { FacturacionService } from '../facturacion/facturacion.service';
import { NumeracionService } from './numeracion.service';
import { CrearDevolucionDto, LineaDevolucionDto } from './dto/devolucion.dto';

const EPS = 1e-6;

/**
 * Devolución de una venta (RF-VEN devolución). En UNA transacción: reingresa el
 * stock al kardex (DEVOLUCION_CLIENTE, con el costo de la venta), crea la
 * Devolución + líneas, baja la cartera si la venta fue a crédito, y crea la
 * NOTA CRÉDITO como OUTBOX. Luego la transmite a la DIAN (referencia el CUFE
 * original). Valida que no se devuelva más de lo vendido/pendiente.
 *
 * La mercancía vuelve **con su trazabilidad**: al lote del que salió y, si el
 * producto maneja series, a las series concretas que trae el cliente, que
 * quedan otra vez DISPONIBLES para volverse a vender.
 */
@Injectable()
export class DevolucionesService {
  private readonly logger = new Logger(DevolucionesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly kardex: KardexService,
    private readonly numeracion: NumeracionService,
    private readonly facturacion: FacturacionService,
    private readonly lotes: LotesService,
  ) {}

  async crear(dto: CrearDevolucionDto, usuarioId?: string) {
    const factura = await this.prisma.factura.findUnique({
      where: { id: dto.facturaId },
      include: {
        lineas: {
          include: {
            impuestos: true,
            componentesKit: true,
            producto: { select: { id: true, nombre: true, esKit: true, manejaLote: true, manejaSerie: true } },
          },
        },
        cxc: true,
      },
    });
    if (!factura) throw new NotFoundException('Factura no encontrada');

    // Movimientos con los que salió la mercancía: de ahí se recupera el lote y
    // se sabe qué series se entregaron en esta factura.
    const salidas = await this.prisma.movimientoInventario.findMany({
      where: { refTipo: 'FACTURA', refId: factura.id, tipo: TipoMovimiento.SALIDA },
      select: { productoId: true, loteId: true, serieId: true, cantidad: true },
    });

    // Devoluciones previas por línea (en UDM base) para no exceder lo vendido.
    const previas = await this.prisma.devolucionLinea.findMany({
      where: { facturaLineaId: { in: factura.lineas.map((l) => l.id) } },
      select: { facturaLineaId: true, cantidad: true },
    });
    const yaDevuelto = new Map<string, number>();
    for (const p of previas) {
      yaDevuelto.set(p.facturaLineaId, (yaDevuelto.get(p.facturaLineaId) ?? 0) + Number(p.cantidad));
    }

    const calc: Array<{
      fl: (typeof factura.lineas)[number];
      baseReingreso: Decimal;
      valor: Decimal;
      loteId?: string;
      /** Series devueltas, con el lote por el que salió cada una. */
      series: Array<{ id: string; loteId?: string }>;
      /** Piezas a reingresar cuando la línea es un kit (el kit no tiene stock). */
      piezasKit?: Array<{
        productoId: string;
        cantidad: Decimal;
        costoUnitario: Decimal;
        loteId?: string;
      }>;
    }> = [];

    for (const dl of dto.lineas.filter((l) => Number(l.cantidad) > 0)) {
      const fl = factura.lineas.find((f) => f.id === dl.facturaLineaId);
      if (!fl) throw new BadRequestException('Una línea no pertenece a la factura');
      /*
        Un KIT se devuelve contra las PIEZAS con las que salió, nunca contra el
        kit: el kit no tiene existencias propias, así que reingresarlo le
        inventaría stock a algo que nunca lo tuvo y las piezas no volverían a
        la estantería.

        Cuáles fueron esas piezas se lee de `factura_linea_kit`, la foto que se
        guardó AL VENDER. Recalcularla desde el kit actual no sirve: la receta
        pudo cambiar entre la venta y la devolución.
      */
      if (fl.producto.esKit && fl.componentesKit.length === 0) {
        // Kits vendidos antes de que existiera la foto (o kit sin piezas).
        throw new BadRequestException(
          `${fl.producto.nombre} se vendió antes de que el sistema guardara la composición del kit, así que no se puede devolver automáticamente. Registra la devolución de las piezas por separado.`,
        );
      }
      const vendidoUdm = Number(fl.cantidad);
      const devolverUdm = Number(dl.cantidad);
      if (devolverUdm > vendidoUdm + EPS) {
        throw new BadRequestException(`No puedes devolver más de lo vendido en una línea`);
      }
      const fraccion = vendidoUdm > 0 ? devolverUdm / vendidoUdm : 0;
      const baseReingreso = new Decimal(fl.cantidadBase.toString()).times(fraccion);
      const yaBase = yaDevuelto.get(fl.id) ?? 0;
      if (baseReingreso.toNumber() + yaBase > Number(fl.cantidadBase) + EPS) {
        throw new BadRequestException('La cantidad supera lo pendiente por devolver en esa línea');
      }
      const subtotal = new Decimal(fl.subtotal.toString()).times(fraccion);
      const iva = fl.impuestos.reduce(
        (a, i) => a.plus(new Decimal(i.valor.toString()).times(fraccion)),
        new Decimal(0),
      );
      const valor = subtotal.plus(iva);

      // Un kit no movió kardex por sí mismo: lo que vuelve son sus piezas, en
      // la misma proporción que se devuelve del kit.
      if (fl.producto.esKit) {
        const piezas = fl.componentesKit.map((c) => ({
          productoId: c.productoId,
          cantidad: new Decimal(c.cantidadBase.toString()).times(fraccion),
          costoUnitario: new Decimal(c.costoUnitario.toString()),
          loteId: c.loteId ?? undefined,
        }));
        calc.push({ fl, baseReingreso, valor, series: [], piezasKit: piezas });
        continue;
      }

      const { loteId, series } = await this.resolverTrazabilidad(
        factura.id,
        fl,
        dl,
        baseReingreso,
        salidas,
      );
      calc.push({ fl, baseReingreso, valor, loteId, series });
    }
    if (calc.length === 0) throw new BadRequestException('Indica al menos una línea con cantidad a devolver');

    const total = calc.reduce((a, l) => a.plus(l.valor), new Decimal(0));

    // ── Retención: se revierte en la misma proporción que se devuelve ──
    // La nota crédito vale el BRUTO (es lo que ve la DIAN y lo que se guarda en
    // `devolucion.total`), pero el cliente que retiene solo nos pagó el NETO.
    // Devolverle el bruto sería regalarle la retención, así que lo que se cruza
    // contra cartera o sale del cajón es el bruto MENOS la parte de retención
    // que esta devolución revierte.
    const retencionRevertida = await this.retencionADevolver(factura, total);
    const aDevolver = total.minus(retencionRevertida);

    // ── Plata: qué se cruza contra la cartera y qué hay que devolverle ──
    // Si la venta fue a crédito y todavía debe, la nota crédito baja esa deuda;
    // solo el excedente (lo que el cliente YA pagó) sale como reembolso.
    const saldoCxc = factura.cxc
      ? new Decimal(factura.cxc.saldo.toString())
      : new Decimal(0);
    const rebajaCartera = Decimal.min(saldoCxc, aDevolver);
    const reembolso = aDevolver.minus(rebajaCartera);

    let metodoReembolso = dto.metodoReembolso;
    if (reembolso.greaterThan(0) && !metodoReembolso) {
      throw new BadRequestException(
        `Indica cómo se le devuelven ${reembolso.toFixed(2)} al cliente (metodoReembolso)`,
      );
    }
    if (reembolso.lessThanOrEqualTo(0)) metodoReembolso = 'NINGUNO';

    const montoReembolso = metodoReembolso === 'NINGUNO' ? new Decimal(0) : reembolso;

    // El efectivo que sale del cajón tiene que quedar en el arqueo del turno.
    let turnoCajaId: string | null = null;
    if (metodoReembolso === 'EFECTIVO') {
      const turno = await this.prisma.turnoCaja.findFirst({
        where: { cajeroId: usuarioId, estado: EstadoTurnoCaja.ABIERTO },
        select: { id: true },
      });
      if (!turno) {
        throw new BadRequestException(
          'Para devolver efectivo necesitas un turno de caja abierto (el dinero debe salir del arqueo)',
        );
      }
      turnoCajaId = turno.id;
    }

    const { devolucionId, documentoFiscalId } = await this.prisma.$transaction(async (tx) => {
      const numero = await this.numeracion.siguiente(TipoDocumentoFiscal.NOTA_CREDITO, tx);

      const dev = await tx.devolucion.create({
        data: {
          facturaId: factura.id,
          motivo: dto.motivo,
          total: total.toFixed(2),
          retencionRevertida: retencionRevertida.toFixed(2),
          turnoCajaId,
          metodoReembolso:
            metodoReembolso && metodoReembolso !== 'NINGUNO'
              ? (metodoReembolso as MetodoPago)
              : null,
          montoReembolso: montoReembolso.toFixed(2),
          lineas: {
            create: calc.map((l) => ({
              facturaLineaId: l.fl.id,
              cantidad: l.baseReingreso.toFixed(4),
              valor: l.valor.toFixed(2),
            })),
          },
        },
      });

      // Reingresa stock (entrada) con el costo snapshot de la venta.
      for (const l of calc) {
        if (l.piezasKit) {
          // El kit vuelve como sus piezas, cada una a su lote de origen.
          for (const pieza of l.piezasKit) {
            await this.kardex.registrar(
              {
                productoId: pieza.productoId,
                bodegaId: factura.bodegaId,
                loteId: pieza.loteId,
                tipo: TipoMovimiento.DEVOLUCION_CLIENTE,
                cantidad: pieza.cantidad,
                costoUnitario: pieza.costoUnitario.toString(),
                nota: `Devolución de kit ${l.fl.producto.nombre}`,
                refTipo: 'DEVOLUCION',
                refId: dev.id,
                usuarioId,
              },
              tx,
            );
          }
        } else if (l.series.length) {
          // Con series se reingresa unidad por unidad, cada una con la suya:
          // igual que en la venta, así el kardex sigue contando lo mismo que
          // el listado de series y se sabe cuál volvió.
          for (const serie of l.series) {
            await this.kardex.registrar(
              {
                productoId: l.fl.productoId,
                bodegaId: factura.bodegaId,
                serieId: serie.id,
                loteId: serie.loteId,
                tipo: TipoMovimiento.DEVOLUCION_CLIENTE,
                cantidad: 1,
                costoUnitario: l.fl.costoUnitario.toString(),
                nota: `Devolución de factura`,
                refTipo: 'DEVOLUCION',
                refId: dev.id,
                usuarioId,
              },
              tx,
            );
          }
          // La unidad vuelve a estar en venta.
          await this.lotes.marcarDisponibles(
            l.series.map((s) => s.id),
            tx,
          );
        } else {
          await this.kardex.registrar(
            {
              productoId: l.fl.productoId,
              bodegaId: factura.bodegaId,
              loteId: l.loteId,
              tipo: TipoMovimiento.DEVOLUCION_CLIENTE,
              cantidad: l.baseReingreso,
              costoUnitario: l.fl.costoUnitario.toString(),
              nota: `Devolución de factura`,
              refTipo: 'DEVOLUCION',
              refId: dev.id,
              usuarioId,
            },
            tx,
          );
        }
      }

      // Si la venta fue a crédito, la nota crédito baja la cartera.
      if (factura.cxc && rebajaCartera.greaterThan(0)) {
        const nuevoSaldo = saldoCxc.minus(rebajaCartera);
        await tx.cuentaPorCobrar.update({
          where: { id: factura.cxc.id },
          data: {
            saldo: nuevoSaldo.toFixed(2),
            ...(nuevoSaldo.lessThanOrEqualTo(0) ? { estado: EstadoCxC.PAGADA } : {}),
          },
        });
        await tx.tercero.update({
          where: { id: factura.cxc.terceroId },
          data: { saldoCartera: { decrement: rebajaCartera.toFixed(2) } },
        });
      }

      const documento = await tx.documentoFiscal.create({
        data: {
          tipo: TipoDocumentoFiscal.NOTA_CREDITO,
          estado: EstadoDocumentoFiscal.PENDIENTE_TRANSMISION,
          resolucionId: numero.resolucionId,
          prefijo: numero.prefijo,
          numero: numero.numero,
          esContingencia: numero.esContingencia,
          devolucionId: dev.id,
        },
      });

      return { devolucionId: dev.id, documentoFiscalId: documento.id };
    });

    await this.facturacion.transmitir(documentoFiscalId).catch((err) => {
      this.logger.warn(`Transmisión nota crédito diferida (contingencia): ${err?.message ?? err}`);
    });

    return this.obtener(devolucionId);
  }

  /**
   * De dónde salió lo que vuelve: el lote y —si el producto maneja series— las
   * unidades concretas que el cliente trae.
   *
   * El lote no se le pide al cajero: se deduce del movimiento con el que salió
   * la mercancía. Solo hay que indicarlo cuando la factura despachó ese mismo
   * producto desde varios lotes y no hay forma de adivinar cuál vuelve.
   */
  /**
   * Parte de la retención de la factura que revierte esta devolución.
   *
   * Se reparte a prorrata de lo devuelto sobre el total facturado, con dos
   * guardas que importan más que la fórmula:
   *
   * - Si se devuelve la factura ENTERA se revierte la retención exacta, sin
   *   pasar por la regla de tres: dos redondeos a dos decimales dejarían un
   *   peso colgado que nadie sabría a quién pertenece.
   * - Nunca se revierte más de lo que queda por revertir. Varias devoluciones
   *   parciales redondeando hacia arriba podrían sumar más que la retención
   *   original y terminaríamos devolviéndole al cliente plata que la DIAN tiene.
   */
  private async retencionADevolver(
    factura: { id: string; total: Prisma.Decimal; retencionTotal: Prisma.Decimal },
    totalDevuelto: Decimal,
  ): Promise<Decimal> {
    const retencionTotal = new Decimal(factura.retencionTotal.toString());
    if (retencionTotal.lessThanOrEqualTo(0)) return new Decimal(0);

    const previas = await this.prisma.devolucion.aggregate({
      where: { facturaId: factura.id },
      _sum: { retencionRevertida: true },
    });
    const yaRevertida = new Decimal((previas._sum.retencionRevertida ?? 0).toString());
    const disponible = Decimal.max(retencionTotal.minus(yaRevertida), new Decimal(0));
    if (disponible.lessThanOrEqualTo(0)) return new Decimal(0);

    const totalFactura = new Decimal(factura.total.toString());
    if (totalFactura.lessThanOrEqualTo(0)) return new Decimal(0);
    if (totalDevuelto.greaterThanOrEqualTo(totalFactura)) return disponible;

    const proporcional = retencionTotal
      .times(totalDevuelto)
      .dividedBy(totalFactura)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return Decimal.min(proporcional, disponible);
  }

  private async resolverTrazabilidad(
    facturaId: string,
    fl: { id: string; productoId: string; cantidadBase: unknown; producto: { nombre: string; manejaLote: boolean; manejaSerie: boolean } },
    dl: LineaDevolucionDto,
    baseReingreso: Decimal,
    salidas: Array<{ productoId: string; loteId: string | null; serieId: string | null; cantidad: unknown }>,
  ): Promise<{ loteId?: string; series: Array<{ id: string; loteId?: string }> }> {
    const producto = fl.producto;
    const movs = salidas.filter((m) => m.productoId === fl.productoId);

    if (producto.manejaSerie) {
      const ids = [...new Set(dl.serieIds ?? [])];
      if (!baseReingreso.isInteger()) {
        throw new BadRequestException(
          `${producto.nombre} se cuenta por unidades: no se puede devolver ${baseReingreso.toString()}`,
        );
      }
      const esperadas = baseReingreso.toNumber();
      if (ids.length !== esperadas) {
        throw new BadRequestException(
          `Indica las ${esperadas} series de ${producto.nombre} que devuelve el cliente (recibí ${ids.length})`,
        );
      }
      const { origen } = await this.lotes.validarSeriesParaDevolucion(fl.productoId, facturaId, ids);
      return {
        series: ids.map((id) => ({ id, loteId: origen.get(id)?.loteId ?? undefined })),
      };
    }

    if (dl.serieIds?.length) {
      throw new BadRequestException(`${producto.nombre} no maneja series; no se pueden indicar`);
    }

    if (!producto.manejaLote) return { series: [] };

    const lotesVendidos = [...new Set(movs.map((m) => m.loteId).filter((id): id is string => !!id))];
    if (dl.loteId) {
      if (!lotesVendidos.includes(dl.loteId)) {
        throw new BadRequestException(`Ese lote de ${producto.nombre} no salió en esta factura`);
      }
      return { loteId: dl.loteId, series: [] };
    }
    if (lotesVendidos.length <= 1) return { loteId: lotesVendidos[0], series: [] };

    // Varios lotes del mismo producto en la factura: se desempata por la línea
    // cuya cantidad coincide; si sigue habiendo dudas, decide el operador.
    const cantidadLinea = new Decimal(String(fl.cantidadBase));
    const candidatos = [
      ...new Set(
        movs
          .filter((m) => new Decimal(String(m.cantidad)).abs().equals(cantidadLinea))
          .map((m) => m.loteId)
          .filter((id): id is string => !!id),
      ),
    ];
    if (candidatos.length === 1) return { loteId: candidatos[0], series: [] };
    throw new BadRequestException(
      `Esta factura despachó ${producto.nombre} desde varios lotes: indica a cuál se reingresa (loteId)`,
    );
  }

  async listar() {
    const devoluciones = await this.prisma.devolucion.findMany({
      orderBy: { creadoEn: 'desc' },
      take: 100,
      include: {
        factura: { select: { id: true, tercero: { select: { nombre: true } } } },
        documentoFiscal: { select: { prefijo: true, numero: true, estado: true, cufe: true } },
        _count: { select: { lineas: true } },
      },
    });
    return devoluciones.map((d) => ({
      id: d.id,
      motivo: d.motivo,
      total: d.total.toString(),
      metodoReembolso: d.metodoReembolso,
      montoReembolso: d.montoReembolso.toString(),
      creadoEn: d.creadoEn,
      cliente: d.factura.tercero?.nombre ?? 'Consumidor final',
      items: d._count.lineas,
      notaCredito: d.documentoFiscal ? `${d.documentoFiscal.prefijo}-${d.documentoFiscal.numero}` : null,
      estadoDian: d.documentoFiscal?.estado ?? null,
    }));
  }

  async obtener(id: string) {
    const d = await this.prisma.devolucion.findUnique({
      where: { id },
      include: { lineas: true, documentoFiscal: true, factura: { select: { id: true } } },
    });
    if (!d) throw new NotFoundException('Devolución no encontrada');

    // Qué unidades concretas volvieron (si el producto maneja series).
    const reingresos = await this.prisma.movimientoInventario.findMany({
      where: { refTipo: 'DEVOLUCION', refId: id, serieId: { not: null } },
      select: { serie: { select: { id: true, numeroserie: true, estado: true } } },
    });

    return {
      ...d,
      series: reingresos
        .filter((m) => m.serie)
        .map((m) => ({
          id: m.serie!.id,
          numeroSerie: m.serie!.numeroserie,
          estado: m.serie!.estado,
        })),
    };
  }
}
