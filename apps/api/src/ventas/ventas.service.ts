import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  EstadoCotizacion,
  EstadoCxC,
  EstadoDocumentoFiscal,
  EstadoFactura,
  MetodoPago,
  Prisma,
  TipoDocumentoFiscal,
  TipoMovimiento,
} from '@ferreteria/db';
import Decimal from 'decimal.js';
import { formatearCop } from '@ferreteria/shared';
import { repartirEntrega } from './entrega-pedido';
import { PrismaService } from '../prisma/prisma.service';
import { KardexService } from '../inventario/kardex.service';
import { LotesService } from '../inventario/lotes.service';
import { FacturacionService } from '../facturacion/facturacion.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { CrearVentaDto, LineaVentaDto } from './dto/crear-venta.dto';
import { PromocionesService } from '../promociones/promociones.service';
import { ImpuestosService } from './impuestos.service';
import { NumeracionService } from './numeracion.service';
import { RetencionesService } from './retenciones.service';

const DIAS_CREDITO_DEFAULT = 30;

interface LineaPreparada {
  productoId: string;
  udmId: string;
  cantidad: Decimal; // en UDM seleccionada
  cantidadBase: Decimal; // en UDM base (kardex)
  precioUnitario: Decimal;
  descuento: Decimal;
  subtotal: Decimal; // base gravable de la línea = precio*cantidad - descuento
  costoUnitario: Decimal; // snapshot para margen
  impuestos: Array<{ impuestoId: string; baseGravable: Decimal; tarifa: Decimal; valor: Decimal }>;
  /** Lote del que se despacha (solo productos con trazabilidad por lote). */
  loteId?: string;
  /** Series entregadas (solo productos con trazabilidad unitaria). */
  serieIds?: string[];
  /**
   * Parte de la línea que NO descuenta kardex: servicios (no tienen
   * existencias) y repuestos que ya salieron del inventario al repararse la
   * orden de taller. Sin esto, cobrar el taller descontaría el stock dos veces.
   */
  sinKardex: Decimal;
  /**
   * Componentes a descontar cuando la línea es un KIT (RF-INV-04). El kit no
   * tiene existencias propias: la factura muestra UNA línea con el kit y su
   * precio, pero el inventario se mueve contra los componentes.
   */
  componentesKit?: ComponenteKitPreparado[];
}

/** Un componente de kit ya resuelto: cuánto sale, de qué lote y a qué costo. */
interface ComponenteKitPreparado {
  productoId: string;
  nombre: string;
  /** Total a descontar por la línea entera (cantidad por kit × kits vendidos). */
  cantidadBase: Decimal;
  costoUnitario: Decimal;
  loteId?: string;
}

/** Estados de una orden de taller que ya se puede cobrar. */
const SERVICIO_COBRABLE = ['TERMINADA', 'ENTREGADA', 'CERRADA'];

/**
 * Flujo de venta de mostrador (RF-POS). La venta de mostrador ES la factura:
 * no pasa por orden_venta. En UNA transacción descuenta el kardex (con bloqueo
 * optimista anti-sobreventa, RF-POS-08), liquida impuestos por línea (RF-TRIB),
 * registra pagos múltiples (RF-POS-04), arma cartera si es a crédito (RF-CLI-02),
 * y crea el documento fiscal como OUTBOX (PENDIENTE_TRANSMISION).
 *
 * Tras confirmar, transmite a la DIAN vía el puerto (RF-POS-05). Si la DIAN/PT no
 * responde, la venta YA quedó firme y el documento pasa a CONTINGENCIA (RF-POS-07):
 * una caída de red nunca detiene la caja.
 */
@Injectable()
export class VentasService {
  private readonly logger = new Logger(VentasService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly kardex: KardexService,
    private readonly impuestos: ImpuestosService,
    private readonly numeracion: NumeracionService,
    private readonly facturacion: FacturacionService,
    private readonly notificaciones: NotificacionesService,
    private readonly promociones: PromocionesService,
    private readonly lotes: LotesService,
    private readonly retenciones: RetencionesService,
  ) {}

  /**
   * Venta idempotente: con una clave de idempotencia, un segundo intento con la
   * MISMA clave devuelve la venta original en vez de cobrar y descontar stock
   * dos veces (doble clic del cajero, reintento del navegador, red intermitente).
   */
  async crearIdempotente(dto: CrearVentaDto, usuarioId: string, clave?: string) {
    if (!clave) return this.crear(dto, usuarioId);

    const previa = await this.prisma.claveIdempotencia.findUnique({ where: { clave } });
    if (previa) return this.resolverClave(previa.refId);

    // La clave se RESERVA antes de facturar: si dos peticiones idénticas entran
    // a la vez, la segunda choca contra la llave primaria y no duplica la venta.
    try {
      await this.prisma.claveIdempotencia.create({
        data: { clave, recurso: 'venta', refId: '' },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        const otra = await this.prisma.claveIdempotencia.findUnique({ where: { clave } });
        return this.resolverClave(otra?.refId ?? '');
      }
      throw err;
    }

    try {
      const venta = await this.crear(dto, usuarioId);
      await this.prisma.claveIdempotencia.update({
        where: { clave },
        data: { refId: venta.id },
      });
      return venta;
    } catch (err) {
      // La venta no se concretó (sin stock, pago insuficiente…): libera la clave
      // para que el cajero pueda corregir y reintentar con la misma.
      await this.prisma.claveIdempotencia.delete({ where: { clave } }).catch(() => undefined);
      throw err;
    }
  }

  /** Una clave reservada sin refId significa que la venta gemela sigue en curso. */
  private resolverClave(refId: string) {
    if (!refId) {
      throw new ConflictException('Esta venta ya se está procesando; espera el resultado');
    }
    return this.obtener(refId);
  }

  async crear(dto: CrearVentaDto, usuarioId?: string) {
    // Multi-sede: si la venta va asociada a un turno de caja, la bodega/sede se
    // DERIVA del turno abierto (no se confía en la que envíe el cliente). Así el
    // POS no puede facturar contra otra sede aunque manipule el request.
    if (dto.turnoCajaId) {
      const turno = await this.prisma.turnoCaja.findUnique({
        where: { id: dto.turnoCajaId },
        include: { caja: true },
      });
      if (!turno) throw new NotFoundException('Turno de caja no encontrado');
      if (turno.estado !== 'ABIERTO') {
        throw new BadRequestException('El turno de caja está cerrado');
      }
      dto.bodegaId = turno.caja.bodegaId;
    }

    const bodega = await this.prisma.bodega.findUnique({ where: { id: dto.bodegaId } });
    if (!bodega) throw new NotFoundException('Bodega no encontrada');

    // Venta que proviene de una cotización: debe estar vigente y sin convertir.
    if (dto.cotizacionId) {
      const cot = await this.prisma.cotizacion.findUnique({
        where: { id: dto.cotizacionId },
        include: { factura: { select: { id: true } } },
      });
      if (!cot) throw new NotFoundException('Cotización no encontrada');
      if (cot.estado === 'ANULADA') throw new BadRequestException('La cotización está anulada');
      if (cot.factura) throw new BadRequestException('La cotización ya fue convertida en venta');
    }

    // Venta que entrega un pedido/encargo: debe existir y no estar cerrado.
    if (dto.pedidoId) {
      const ped = await this.prisma.pedido.findUnique({ where: { id: dto.pedidoId } });
      if (!ped) throw new NotFoundException('Pedido no encontrado');
      if (ped.estado === 'COMPLETADO') throw new BadRequestException('El pedido ya fue entregado');
      if (ped.estado === 'ANULADO') throw new BadRequestException('El pedido está anulado');
    }

    // Venta que cobra una orden de taller: tiene que estar terminada y sin
    // cobrar. Los repuestos que ya salieron del inventario en la reparación no
    // se vuelven a descontar (lo resuelve `prepararLineas`).
    if (dto.ordenServicioId) {
      const os = await this.prisma.ordenServicio.findUnique({
        where: { id: dto.ordenServicioId },
        select: { id: true, numero: true, estado: true, facturaId: true },
      });
      if (!os) throw new NotFoundException('Orden de servicio no encontrada');
      if (os.facturaId) {
        throw new BadRequestException(`La orden ${os.numero} ya fue facturada`);
      }
      if (!SERVICIO_COBRABLE.includes(os.estado)) {
        throw new BadRequestException(
          `La orden ${os.numero} está ${os.estado}: termínala antes de cobrarla`,
        );
      }
    }

    const tercero = dto.terceroId
      ? await this.prisma.tercero.findUnique({ where: { id: dto.terceroId } })
      : null;
    if (dto.terceroId && !tercero) throw new NotFoundException('Cliente no encontrado');

    // ── 1. Preparar líneas (lecturas + cálculo, sin escribir) ──
    const lineas = await this.prepararLineas(dto, tercero?.listaPrecioId ?? null);

    const subtotal = lineas.reduce((acc, l) => acc.plus(l.subtotal), new Decimal(0));
    const impuestoTotal = lineas.reduce(
      (acc, l) => l.impuestos.reduce((a, i) => a.plus(i.valor), acc),
      new Decimal(0),
    );
    const descuentoTotal = lineas.reduce((acc, l) => acc.plus(l.descuento), new Decimal(0));
    const total = subtotal.plus(impuestoTotal);

    // ── 1b. Retenciones que nos practica el comprador ──
    // Bajan lo que el cliente PAGA, nunca lo que la factura dice: subtotal, IVA
    // y total quedan intactos (es lo que ve la DIAN) y el NETO es lo que entra a
    // caja o queda en cartera. Antes esto era `retencionTotal: '0.00'` fijo, así
    // que a una constructora se le facturaba el total, consignaba el neto y la
    // diferencia se quedaba en la cartera cobrándose sola para siempre.
    const retenciones = await this.retenciones.calcular({ tercero, subtotal, impuestoTotal });
    const retencionTotal = retenciones.total;
    for (const aviso of retenciones.avisos) {
      this.logger.warn(`Retenciones no aplicadas: ${aviso}`);
    }
    const netoACobrar = total.minus(retencionTotal);
    if (retencionTotal.greaterThan(0) && netoACobrar.lessThanOrEqualTo(0)) {
      // Tarifas mal parametrizadas (un 25 en vez de 0,025). Mejor no vender que
      // emitir una factura que se cobra a sí misma.
      throw new BadRequestException(
        `Las retenciones (${formatearCop(retencionTotal.toNumber())}) se comen el total de la factura (${formatearCop(total.toNumber())}). Revise las tarifas en Configuración › Retenciones.`,
      );
    }

    // ── 2. Pagos y crédito ──
    // Todo lo que sigue razona sobre el NETO: el cliente que retiene no paga el
    // total, y exigírselo dejaría la venta en "pago insuficiente".
    const pagos = [...(dto.pagos ?? [])];
    // Redondeo COP (§5): en efectivo no circulan monedas por debajo del paso de
    // redondeo, así que el cajero cobra la cifra redondeada. El faltante se
    // registra como "ajuste al peso" (método OTRO) para que Σ pagos siga siendo
    // exactamente el total de la factura: la DIAN ve el total intacto y el
    // arqueo solo cuenta como efectivo lo que de verdad entró al cajón.
    const ajuste = await this.ajusteRedondeo(dto, netoACobrar, pagos);
    if (ajuste) pagos.push(ajuste);

    const pagado = pagos.reduce((acc, p) => acc.plus(p.monto), new Decimal(0));
    const montoCredito = this.resolverCredito(dto, netoACobrar, pagado, tercero);

    const estado = this.estadoFactura(netoACobrar, pagado, montoCredito);

    // ── 3. Transacción: stock + factura + pagos + cartera + outbox fiscal ──
    const { facturaId, documentoFiscalId } = await this.prisma.$transaction(async (tx) => {
      const numero = await this.numeracion.siguiente(TipoDocumentoFiscal.FACTURA_VENTA, tx, {
        esContingencia: dto.esContingencia,
      });

      const factura = await tx.factura.create({
        data: {
          bodegaId: dto.bodegaId,
          terceroId: tercero?.id,
          // Adquiriente ocasional (no registrado): solo si no hay tercero.
          adquirenteTipoDoc: !tercero ? dto.adquirenteOcasional?.tipoDocumento : null,
          adquirenteDocumento: !tercero ? dto.adquirenteOcasional?.documento : null,
          adquirenteNombre: !tercero ? dto.adquirenteOcasional?.nombre : null,
          adquirenteEmail: !tercero ? dto.adquirenteOcasional?.email : null,
          turnoCajaId: dto.turnoCajaId,
          cotizacionId: dto.cotizacionId,
          vendedorId: usuarioId,
          estado,
          subtotal: subtotal.toFixed(2),
          descuentoTotal: descuentoTotal.toFixed(2),
          impuestoTotal: impuestoTotal.toFixed(2),
          retencionTotal: retencionTotal.toFixed(2),
          total: total.toFixed(2),
          retenciones: {
            create: retenciones.lineas.map((r) => ({
              conceptoId: r.conceptoId,
              base: r.base.toFixed(2),
              tarifa: r.tarifa.toFixed(4),
              valor: r.valor.toFixed(2),
            })),
          },
        },
      });

      // Si la venta proviene de una cotización, se marca CONVERTIDA.
      if (dto.cotizacionId) {
        await tx.cotizacion.update({
          where: { id: dto.cotizacionId },
          data: { estado: 'CONVERTIDA' },
        });
      }

      // Si la venta entrega un pedido, se abona LÍNEA POR LÍNEA lo despachado.
      // Antes se marcaba COMPLETADO de golpe: entregar la mitad de un encargo
      // lo daba por cerrado y el resto desaparecía de la pantalla de pedidos.
      if (dto.pedidoId) {
        await this.abonarPedido(dto.pedidoId, lineas, tx);
      }

      // La orden de taller queda ligada a su factura: de ahí sale que ya se
      // cobró y no se puede volver a facturar.
      if (dto.ordenServicioId) {
        await tx.ordenServicio.update({
          where: { id: dto.ordenServicioId },
          data: { facturaId: factura.id },
        });
      }

      for (const l of lineas) {
        // Descuenta el kardex (SALIDA) con bloqueo optimista; lanza si no hay stock.
        // Lo que ya salió (repuestos del taller) o nunca tuvo existencias
        // (servicios) se factura sin tocar el inventario.
        const aDescontar = l.cantidadBase.minus(l.sinKardex);
        if (aDescontar.lessThanOrEqualTo(0)) {
          // sin movimiento de inventario
        } else if (l.serieIds?.length) {
          // Con series se emite UN movimiento por unidad, cada uno con su serie:
          // es la única forma de saber después a quién se le entregó cuál.
          // El total sigue cuadrando (n movimientos de 1 = cantidadBase).
          await this.lotes.marcarVendidas(l.serieIds, tx);
          for (const serieId of l.serieIds) {
            await this.kardex.registrar(
              {
                productoId: l.productoId,
                bodegaId: dto.bodegaId,
                serieId,
                loteId: l.loteId,
                tipo: TipoMovimiento.SALIDA,
                cantidad: 1,
                costoUnitario: l.costoUnitario,
                refTipo: 'FACTURA',
                refId: factura.id,
                usuarioId,
              },
              tx,
            );
          }
        } else {
          await this.kardex.registrar(
            {
              productoId: l.productoId,
              bodegaId: dto.bodegaId,
              loteId: l.loteId,
              tipo: TipoMovimiento.SALIDA,
              cantidad: aDescontar,
              costoUnitario: l.costoUnitario,
              refTipo: 'FACTURA',
              refId: factura.id,
              usuarioId,
            },
            tx,
          );
        }

        // Kit (RF-INV-04): el kardex se mueve contra las piezas. El bloqueo
        // optimista de `registrar` es el mismo, así que si falta una sola pieza
        // la venta entera revienta con 409 y no queda a medias.
        for (const c of l.componentesKit ?? []) {
          await this.kardex.registrar(
            {
              productoId: c.productoId,
              bodegaId: dto.bodegaId,
              loteId: c.loteId,
              tipo: TipoMovimiento.SALIDA,
              cantidad: c.cantidadBase,
              costoUnitario: c.costoUnitario,
              refTipo: 'FACTURA',
              refId: factura.id,
              usuarioId,
            },
            tx,
          );
        }

        await tx.facturaLinea.create({
          data: {
            facturaId: factura.id,
            productoId: l.productoId,
            udmId: l.udmId,
            cantidad: l.cantidad.toFixed(4),
            cantidadBase: l.cantidadBase.toFixed(4),
            precioUnitario: l.precioUnitario.toFixed(2),
            descuento: l.descuento.toFixed(2),
            subtotal: l.subtotal.toFixed(2),
            costoUnitario: l.costoUnitario.toFixed(4),
            impuestos: {
              create: l.impuestos.map((i) => ({
                impuestoId: i.impuestoId,
                baseGravable: i.baseGravable.toFixed(2),
                tarifa: i.tarifa.toFixed(4),
                valor: i.valor.toFixed(2),
              })),
            },
            // Foto de la receta del kit EN ESTA VENTA. Es lo que permite
            // devolverlo después: recalcularla desde el kit actual no sirve
            // porque la composición pudo cambiar entre medias.
            componentesKit: {
              create: (l.componentesKit ?? []).map((c) => ({
                productoId: c.productoId,
                cantidadBase: c.cantidadBase.toFixed(4),
                costoUnitario: c.costoUnitario.toFixed(4),
                loteId: c.loteId,
              })),
            },
          },
        });
      }

      if (pagos.length) {
        await tx.pagoLinea.createMany({
          data: pagos.map((p) => ({
            facturaId: factura.id,
            metodo: p.metodo as MetodoPago,
            monto: new Decimal(p.monto).toFixed(2),
            referencia: p.referencia,
          })),
        });
      }

      if (montoCredito.greaterThan(0) && tercero) {
        const dias = dto.diasCredito ?? DIAS_CREDITO_DEFAULT;
        const vencimiento = new Date();
        vencimiento.setDate(vencimiento.getDate() + dias);
        await tx.cuentaPorCobrar.create({
          data: {
            facturaId: factura.id,
            terceroId: tercero.id,
            monto: montoCredito.toFixed(2),
            saldo: montoCredito.toFixed(2),
            fechaVencimiento: vencimiento,
          },
        });
        // Cupo a prueba de carreras: el chequeo previo (validarPagos) puede ser
        // superado por dos ventas simultáneas del mismo cliente, así que el
        // límite se vuelve a exigir en el UPDATE mismo. Si no cabe, no hay fila
        // actualizada y la venta entera se revierte.
        const monto = montoCredito.toFixed(2);
        const filas = await tx.$executeRaw`
          UPDATE tercero
          SET saldo_cartera = saldo_cartera + ${monto}::numeric
          WHERE id = ${tercero.id}
            AND bloqueado = false
            AND (limite_credito <= 0 OR saldo_cartera + ${monto}::numeric <= limite_credito)`;
        if (filas !== 1) {
          throw new BadRequestException(
            'El cupo de crédito del cliente no alcanza para esta venta (o quedó bloqueado)',
          );
        }
      }

      // OUTBOX fiscal: el documento nace PENDIENTE; la transmisión es posterior.
      const documento = await tx.documentoFiscal.create({
        data: {
          tipo: TipoDocumentoFiscal.FACTURA_VENTA,
          estado: EstadoDocumentoFiscal.PENDIENTE_TRANSMISION,
          resolucionId: numero.resolucionId,
          prefijo: numero.prefijo,
          numero: numero.numero,
          esContingencia: numero.esContingencia,
          facturaId: factura.id,
        },
      });

      return { facturaId: factura.id, documentoFiscalId: documento.id };
    });

    // ── 4. Transmisión DIAN (fuera de la tx; la venta ya es firme) ──
    // No bloquea ni revierte la venta: si falla, queda en CONTINGENCIA (RF-POS-07).
    await this.facturacion.transmitir(documentoFiscalId).catch((err) => {
      this.logger.warn(`Transmisión DIAN diferida (contingencia): ${err?.message ?? err}`);
    });

    return this.obtener(facturaId);
  }

  /** Factura con líneas, impuestos, pagos y estado fiscal. */
  /**
   * Anula una factura (error de digitación en caliente). NO es el camino normal
   * para deshacer una venta ya legalizada: una factura ACEPTADA por la DIAN no
   * se puede borrar, se corrige con nota crédito (devolución). Por eso solo se
   * permite anular documentos que nunca quedaron en firme ante la DIAN.
   *
   * Revierte todo lo que la venta movió: reingresa el stock al kardex, anula la
   * cuenta por cobrar y baja la cartera del cliente, libera la cotización/pedido
   * de origen y marca el documento fiscal como ANULADO.
   */
  async anular(id: string, motivo: string, usuarioId?: string) {
    const factura = await this.prisma.factura.findUnique({
      where: { id },
      include: {
        lineas: true,
        documentoFiscal: true,
        cxc: { include: { abonos: true } },
        devoluciones: { select: { id: true } },
      },
    });
    if (!factura) throw new NotFoundException('Factura no encontrada');

    if (factura.estado === EstadoFactura.ANULADA) {
      throw new BadRequestException('La factura ya está anulada');
    }
    if (factura.documentoFiscal?.estado === EstadoDocumentoFiscal.ACEPTADO) {
      throw new BadRequestException(
        'La DIAN ya aceptó esta factura: no se puede anular, debes emitir una nota crédito (devolución)',
      );
    }
    if (factura.devoluciones.length > 0) {
      throw new BadRequestException(
        'La factura tiene devoluciones registradas: anúlala por nota crédito, no por anulación',
      );
    }
    if (factura.cxc?.abonos.length) {
      throw new BadRequestException(
        'La factura ya tiene abonos de cartera: reversa los recibos antes de anular',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      /*
        Se reversa lo que REALMENTE salió del inventario, leyendo los
        movimientos de la venta — NO las líneas de la factura.

        Las dos cosas no coinciden, y por eso esto dejó de recorrer `lineas`:
         · una línea de servicio (mano de obra) nunca movió stock, y
           reingresarla inventaba existencias de algo que no tiene;
         · un repuesto que el taller ya había consumido movió MENOS de lo que
           dice la línea, así que se devolvía de más;
         · un kit (RF-INV-04) no mueve el kit sino sus componentes: reversar por
           línea le habría dado existencias al kit —que no las tiene— y habría
           dejado a los componentes sin devolver.

        Leer el kardex resuelve los tres de una, porque el kardex es el único
        que sabe qué se movió de verdad.
      */
      const movimientos = await tx.movimientoInventario.findMany({
        where: { refTipo: 'FACTURA', refId: factura.id },
        select: {
          productoId: true,
          bodegaId: true,
          loteId: true,
          serieId: true,
          cantidad: true,
          costoUnitario: true,
        },
      });
      for (const m of movimientos) {
        await this.kardex.registrar(
          {
            productoId: m.productoId,
            bodegaId: m.bodegaId,
            loteId: m.loteId ?? undefined,
            serieId: m.serieId ?? undefined,
            tipo: TipoMovimiento.AJUSTE_POSITIVO,
            // El movimiento guarda el delta CON SIGNO: la salida es negativa.
            cantidad: new Decimal(m.cantidad.toString()).abs(),
            costoUnitario: m.costoUnitario.toString(),
            nota: `Anulación de factura: ${motivo}`,
            refTipo: 'ANULACION_VENTA',
            refId: factura.id,
            usuarioId,
          },
          tx,
        );
      }

      // Las unidades con serie vuelven a la estantería. Sin esto quedaban en
      // VENDIDA con el stock ya reingresado: contaban como existencia pero no
      // se podían volver a vender.
      const serieIds = movimientos.map((m) => m.serieId).filter((s): s is string => !!s);
      if (serieIds.length) await this.lotes.marcarDisponibles(serieIds, tx);

      // La cartera generada por la venta desaparece con ella.
      if (factura.cxc) {
        const saldo = new Decimal(factura.cxc.saldo.toString());
        await tx.cuentaPorCobrar.update({
          where: { id: factura.cxc.id },
          data: { saldo: '0', estado: EstadoCxC.ANULADA },
        });
        if (saldo.greaterThan(0)) {
          await tx.tercero.update({
            where: { id: factura.cxc.terceroId },
            data: { saldoCartera: { decrement: saldo.toFixed(2) } },
          });
        }
      }

      // El documento de origen vuelve a estar disponible.
      if (factura.cotizacionId) {
        await tx.cotizacion.update({
          where: { id: factura.cotizacionId },
          data: { estado: EstadoCotizacion.VIGENTE },
        });
      }

      if (factura.documentoFiscal) {
        await tx.documentoFiscal.update({
          where: { id: factura.documentoFiscal.id },
          data: { estado: EstadoDocumentoFiscal.ANULADO },
        });
      }

      await tx.factura.update({
        where: { id: factura.id },
        data: { estado: EstadoFactura.ANULADA },
      });
    });

    this.logger.warn(`Factura ${id} anulada por ${usuarioId ?? 'sistema'}: ${motivo}`);
    return this.obtener(id);
  }

  async obtener(id: string) {
    const factura = await this.prisma.factura.findUnique({
      where: { id },
      include: {
        tercero: { select: { id: true, nombre: true, documento: true } },
        bodega: { select: { id: true, nombre: true } },
        lineas: {
          include: {
            impuestos: true,
            producto: { select: { nombre: true, sku: true, manejaLote: true, manejaSerie: true, esKit: true } },
          },
        },
        pagos: true,
        retenciones: { include: { concepto: { select: { nombre: true, tipo: true, codigoDian: true } } } },
        documentoFiscal: true,
        cxc: true,
      },
    });
    if (!factura) throw new NotFoundException('Factura no encontrada');

    // Trazabilidad de lo entregado: con qué lote y con qué series salió cada
    // producto. Es lo que necesita el mostrador para recibir una devolución sin
    // tener que adivinar cuál unidad volvió.
    const salidas = await this.prisma.movimientoInventario.findMany({
      where: { refTipo: 'FACTURA', refId: id, tipo: TipoMovimiento.SALIDA },
      select: {
        productoId: true,
        lote: { select: { id: true, codigo: true } },
        serie: { select: { id: true, numeroserie: true, estado: true } },
      },
    });

    /*
      Lo que YA se devolvió de cada línea. El servicio de devoluciones lo calcula
      para rechazar el exceso, pero hasta ahora se quedaba en el backend: el
      mostrador escribía la cantidad a ciegas y solo se enteraba al fallar, con
      un «La cantidad supera lo pendiente por devolver». Devolverlo aquí es lo
      que permite pintar el tope antes de escribir.

      Se guarda en UDM BASE (así lo valida devoluciones.service), así que se
      convierte a la UDM en que se vendió la línea antes de salir.
    */
    const previas = await this.prisma.devolucionLinea.findMany({
      where: { facturaLineaId: { in: factura.lineas.map((l) => l.id) } },
      select: { facturaLineaId: true, cantidad: true },
    });
    const devueltoBase = new Map<string, number>();
    for (const p of previas) {
      devueltoBase.set(
        p.facturaLineaId,
        (devueltoBase.get(p.facturaLineaId) ?? 0) + Number(p.cantidad),
      );
    }

    return {
      ...factura,
      lineas: factura.lineas.map((l) => {
        const suyas = salidas.filter((m) => m.productoId === l.productoId);
        const vendido = Number(l.cantidad);
        const base = Number(l.cantidadBase);
        const yaDevuelto = base > 0 ? (devueltoBase.get(l.id) ?? 0) * (vendido / base) : 0;
        const maxDevolver = Math.max(0, vendido - yaDevuelto);
        return {
          ...l,
          yaDevuelto: Number(yaDevuelto.toFixed(4)),
          maxDevolver: Number(maxDevolver.toFixed(4)),
          // Un kit no se puede devolver todavía (el kardex se movió contra las
          // piezas, no contra el kit). Decirlo aquí evita que el mostrador lo
          // intente y se coma el error al emitir.
          devolvible: !l.producto.esKit && maxDevolver > 0,
          motivoNoDevolvible: l.producto.esKit
            ? 'Es un kit: devuelve las piezas por separado'
            : maxDevolver > 0
              ? null
              : 'Ya se devolvió completa',
          lote: suyas.find((m) => m.lote)?.lote ?? null,
          // Solo se ofrecen las que siguen en poder del cliente: una serie ya
          // devuelta vuelve a DISPONIBLE y no debe aparecer para devolverla otra vez.
          series: suyas
            .filter((m) => m.serie)
            .map((m) => ({
              id: m.serie!.id,
              numeroSerie: m.serie!.numeroserie,
              estado: m.serie!.estado,
              devolvible: m.serie!.estado === 'VENDIDA',
            })),
        };
      }),
    };
  }

  /**
   * Representación gráfica de la factura (para imprimir/enviar): emisor,
   * adquiriente (registrado/ocasional/consumidor final), líneas con IVA,
   * totales, y datos DIAN (CUFE, resolución, URL del QR).
   */
  async representacion(id: string) {
    const factura = await this.prisma.factura.findUnique({
      where: { id },
      include: {
        tercero: { select: { nombre: true, documento: true, tipoDocumento: true, direccion: true, telefono: true, email: true } },
        lineas: {
          include: {
            impuestos: { include: { impuesto: { select: { tipo: true } } } },
            producto: { select: { nombre: true, sku: true } },
          },
        },
        pagos: true,
        retenciones: { include: { concepto: { select: { nombre: true, tipo: true, codigoDian: true } } } },
        documentoFiscal: { include: { resolucion: true } },
      },
    });
    if (!factura) throw new NotFoundException('Factura no encontrada');
    const empresa = await this.prisma.configuracionEmpresa.findFirst();
    const doc = factura.documentoFiscal;

    const adquiriente = factura.tercero
      ? {
          nombre: factura.tercero.nombre,
          documento: factura.tercero.documento,
          tipoDoc: factura.tercero.tipoDocumento,
          direccion: factura.tercero.direccion,
          telefono: factura.tercero.telefono,
          email: factura.tercero.email,
        }
      : factura.adquirenteDocumento
        ? {
            nombre: factura.adquirenteNombre ?? 'Cliente',
            documento: factura.adquirenteDocumento,
            tipoDoc: factura.adquirenteTipoDoc,
            direccion: null,
            telefono: null,
            email: factura.adquirenteEmail,
          }
        : { nombre: 'Consumidor final', documento: '222222222222', tipoDoc: 'NIT', direccion: null, telefono: null, email: null };

    const cufe = doc?.cufe ?? null;
    const res = doc?.resolucion;

    return {
      empresa: empresa
        ? {
            razonSocial: empresa.razonSocial,
            nit: empresa.nit,
            dv: empresa.dv,
            direccion: empresa.direccion,
            telefono: empresa.telefono,
            email: empresa.email,
            logoUrl: empresa.logoUrl,
            ambiente: empresa.feAmbiente,
          }
        : null,
      numeroFiscal: doc ? `${doc.prefijo ?? ''}-${doc.numero ?? ''}` : factura.id.slice(-8).toUpperCase(),
      fecha: factura.creadoEn,
      estado: factura.estado,
      adquiriente,
      lineas: factura.lineas.map((l) => {
        const iva = l.impuestos.find((i) => i.impuesto.tipo === 'IVA');
        return {
          nombre: l.producto.nombre,
          sku: l.producto.sku,
          cantidad: l.cantidad.toString(),
          precioUnitario: l.precioUnitario.toString(),
          descuento: l.descuento.toString(),
          ivaTarifa: iva ? iva.tarifa.toString() : '0',
          ivaValor: iva ? iva.valor.toString() : '0',
          total: l.subtotal.toString(),
        };
      }),
      subtotal: factura.subtotal.toString(),
      descuentoTotal: factura.descuentoTotal.toString(),
      impuestoTotal: factura.impuestoTotal.toString(),
      total: factura.total.toString(),
      // Retenciones practicadas por el comprador. Van DESPUÉS del total en la
      // representación gráfica, nunca dentro: el total es el valor del
      // documento y el neto es lo que se paga.
      retenciones: factura.retenciones.map((r) => ({
        nombre: r.concepto.nombre,
        tipo: r.concepto.tipo,
        codigoDian: r.concepto.codigoDian,
        base: r.base.toString(),
        tarifa: r.tarifa.toString(),
        valor: r.valor.toString(),
      })),
      retencionTotal: factura.retencionTotal.toString(),
      netoAPagar: new Decimal(factura.total.toString())
        .minus(factura.retencionTotal.toString())
        .toFixed(2),
      pagos: factura.pagos.map((p) => ({ metodo: p.metodo, monto: p.monto.toString() })),
      dian: {
        estado: doc?.estado ?? null,
        cufe,
        esContingencia: doc?.esContingencia ?? false,
        resolucion: res
          ? {
              numero: res.resolucionDian,
              prefijo: res.prefijo,
              desde: res.numeroInicial,
              hasta: res.numeroFinal,
              vigenteDesde: res.vigenteDesde,
              vigenteHasta: res.vigenteHasta,
            }
          : null,
        // URL del catálogo DIAN que codifica el QR de la representación gráfica.
        qrUrl: cufe ? `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${cufe}` : null,
      },
    };
  }

  /**
   * Envía la representación de la factura al cliente por el canal indicado.
   * El destino se resuelve del cliente si no se envía explícito. Con el adaptador
   * mock (sin credenciales) responde `simulado: true` sin fallar.
   */
  async enviarFactura(id: string, canal: 'email' | 'whatsapp', destinoManual?: string) {
    const r = await this.representacion(id);
    const destino =
      canal === 'email'
        ? destinoManual || r.adquiriente.email
        : this.normalizarTelefono(destinoManual || r.adquiriente.telefono);
    if (!destino) {
      throw new BadRequestException(
        canal === 'email' ? 'El cliente no tiene correo; indícalo.' : 'El cliente no tiene teléfono; indícalo.',
      );
    }

    const empresa = r.empresa?.razonSocial ?? 'Ferretería';
    const cuerpo = [
      `${empresa} · Factura electrónica ${r.numeroFiscal}`,
      `Total: ${formatearCop(r.total)}`,
      r.dian.cufe ? `CUFE: ${r.dian.cufe}` : '',
      r.dian.qrUrl ? `Verifique su factura ante la DIAN: ${r.dian.qrUrl}` : '',
      '¡Gracias por su compra!',
    ]
      .filter(Boolean)
      .join('\n');

    const resultado = await this.notificaciones.enviar({
      canal,
      destino,
      asunto: `Factura ${r.numeroFiscal} · ${empresa}`,
      cuerpo,
    });
    return { ...resultado, numeroFiscal: r.numeroFiscal };
  }

  /** Teléfono a formato E.164 sin '+': deja solo dígitos y antepone 57 si son 10. */
  private normalizarTelefono(tel?: string | null): string | null {
    if (!tel) return null;
    const d = tel.replace(/\D/g, '');
    if (!d) return null;
    return d.length === 10 ? `57${d}` : d;
  }

  // ──────────────────────────── helpers ────────────────────────────

  private async prepararLineas(
    dto: CrearVentaDto,
    listaPrecioId: string | null,
  ): Promise<LineaPreparada[]> {
    const listaId = listaPrecioId ?? (await this.listaPorDefecto());
    const preparadas: LineaPreparada[] = [];

    // Promociones vigentes una sola vez; el contado habilita PRONTO_PAGO.
    const promosVigentes = await this.promociones.vigentes();
    const contado = !dto.esCredito;

    // Repuestos que la orden de taller ya consumió del inventario: esa parte se
    // factura pero no vuelve a descontar stock.
    const consumido = dto.ordenServicioId
      ? await this.consumidoEnServicio(dto.ordenServicioId)
      : null;

    for (const linea of dto.lineas) {
      const producto = await this.prisma.producto.findUnique({
        where: { id: linea.productoId },
        select: {
          id: true,
          nombre: true,
          activo: true,
          categoriaId: true,
          clasificacionIva: true,
          ivaImpuestoId: true,
          incAplica: true,
          incImpuestoId: true,
          esServicio: true,
          esKit: true,
          manejaLote: true,
          manejaSerie: true,
        },
      });
      if (!producto) throw new NotFoundException(`Producto ${linea.productoId} no encontrado`);
      if (!producto.activo) throw new BadRequestException(`Producto ${producto.nombre} inactivo`);

      const cantidad = new Decimal(linea.cantidad);
      const cantidadBase = await this.convertirABase(linea.productoId, linea.udmId, cantidad);

      const precioUnitario =
        linea.precioUnitario != null
          ? new Decimal(linea.precioUnitario)
          : await this.precioDeLista(linea.productoId, listaId, linea.udmId, producto.nombre);

      const descuentoManual = new Decimal(linea.descuento ?? 0);
      const bruto = precioUnitario.times(cantidad);
      if (descuentoManual.greaterThan(bruto)) {
        throw new BadRequestException(`Descuento mayor al valor de la línea (${producto.nombre})`);
      }
      // Descuento por promoción (la mejor que aplique), sumado al manual sin
      // exceder el valor bruto de la línea. El precio autoritativo lo pone el
      // backend: aunque el POS ya lo muestre, aquí se recalcula.
      const promo = this.promociones.descuentoLinea(
        promosVigentes,
        { productoId: producto.id, categoriaId: producto.categoriaId, cantidad, precioUnitario },
        contado,
      );
      const descuento = Decimal.min(descuentoManual.plus(promo.descuento), bruto);
      const subtotal = bruto.minus(descuento);

      // ── Qué parte de la línea NO mueve inventario ──
      // Un servicio no tiene existencias; un repuesto del taller ya salió
      // cuando se usó en la reparación. Lo que exceda lo consumido sí se
      // descuenta: es mercancía que se lleva de más el cliente.
      let sinKardex = new Decimal(0);
      let costoConsumido: Decimal | null = null;
      let componentesKit: ComponenteKitPreparado[] | undefined;
      if (producto.esServicio) {
        if (linea.loteId || linea.serieIds?.length) {
          throw new BadRequestException(`${producto.nombre} es un servicio: no tiene lote ni serie`);
        }
        sinKardex = cantidadBase;
      } else if (producto.esKit) {
        // Un kit no tiene existencias propias: la factura muestra UNA línea con
        // el kit y su precio, pero lo que sale del inventario son sus piezas.
        if (linea.loteId || linea.serieIds?.length) {
          throw new BadRequestException(
            `${producto.nombre} es un kit: el lote se resuelve por componente, no en la línea`,
          );
        }
        sinKardex = cantidadBase;
        componentesKit = await this.resolverComponentesKit(producto, cantidadBase, dto.bodegaId);
      } else if (consumido) {
        const pendiente = consumido.get(producto.id);
        if (pendiente && pendiente.cantidad.greaterThan(0)) {
          sinKardex = Decimal.min(pendiente.cantidad, cantidadBase);
          costoConsumido = pendiente.costoUnitario;
          pendiente.cantidad = pendiente.cantidad.minus(sinKardex);
        }
      }
      const aDescontar = cantidadBase.minus(sinKardex);

      // El costo del repuesto es el congelado por el taller (así el margen del
      // servicio es el real); lo demás usa el costo promedio del momento.
      // El costo de un kit es la suma de lo que costaron sus piezas, no el
      // `costoPromedio` del kit —que no existe, porque el kit nunca entra al
      // kardex—. Sin esto el margen del kit saldría igual a su precio.
      const costoUnitario = producto.esServicio
        ? new Decimal(0)
        : componentesKit
          ? this.costoDeUnKit(componentesKit, cantidadBase)
          : (costoConsumido ?? (await this.costoSnapshot(linea.productoId, dto.bodegaId)));
      const impuestos = await this.impuestos.impuestosDeLinea(producto, subtotal, this.prisma);

      const { loteId, serieIds } = aDescontar.greaterThan(0)
        ? await this.resolverTrazabilidad(producto, linea, dto.bodegaId, aDescontar)
        : { loteId: undefined, serieIds: undefined };

      preparadas.push({
        productoId: linea.productoId,
        udmId: linea.udmId,
        cantidad,
        cantidadBase,
        precioUnitario,
        descuento,
        subtotal,
        costoUnitario,
        impuestos,
        loteId,
        serieIds,
        sinKardex,
        componentesKit,
      });
    }

    return preparadas;
  }

  /**
   * Piezas que salen del inventario al vender un kit (RF-INV-04).
   *
   * Se resuelve al preparar la línea y no dentro de la transacción para que un
   * kit sin componentes, con una pieza inactiva o sin lote disponible falle
   * ANTES de tomar número de factura.
   */
  private async resolverComponentesKit(
    kit: { id: string; nombre: string },
    kitsVendidos: Decimal,
    bodegaId: string,
  ): Promise<ComponenteKitPreparado[]> {
    const componentes = await this.prisma.kitComponente.findMany({
      where: { productoKitId: kit.id },
      include: {
        productoComponente: {
          select: {
            id: true,
            nombre: true,
            activo: true,
            esKit: true,
            esServicio: true,
            manejaLote: true,
            manejaSerie: true,
          },
        },
      },
    });
    if (!componentes.length) {
      throw new BadRequestException(
        `${kit.nombre} está marcado como kit pero no tiene componentes: no se sabe qué descontar`,
      );
    }

    const preparados: ComponenteKitPreparado[] = [];
    for (const c of componentes) {
      const p = c.productoComponente;
      if (!p.activo) {
        throw new BadRequestException(`El componente ${p.nombre} de ${kit.nombre} está inactivo`);
      }
      // Anidar kits obligaría a expandir en cascada y a detectar ciclos. Se
      // rechaza de frente en vez de descontar de menos en silencio.
      if (p.esKit) {
        throw new BadRequestException(`${p.nombre} es un kit: no se pueden anidar kits`);
      }
      if (p.manejaSerie) {
        throw new BadRequestException(
          `${p.nombre} maneja series y no puede ir dentro de un kit: habría que elegir la serie de cada pieza al vender`,
        );
      }
      // Un servicio dentro de un kit (p. ej. la instalación) es legítimo, pero
      // no tiene existencias: entra al precio del kit y no al kardex.
      if (p.esServicio) continue;

      const cantidad = new Decimal(c.cantidad.toString()).times(kitsVendidos);
      if (cantidad.lessThanOrEqualTo(0)) continue;

      const { loteId } = p.manejaLote
        ? await this.resolverTrazabilidad(p, {}, bodegaId, cantidad)
        : { loteId: undefined };

      preparados.push({
        productoId: p.id,
        nombre: p.nombre,
        cantidadBase: cantidad,
        costoUnitario: await this.costoSnapshot(p.id, bodegaId),
        loteId,
      });
    }
    return preparados;
  }

  /** Costo de UN kit: lo que cuestan sus piezas, repartido entre los kits vendidos. */
  private costoDeUnKit(componentes: ComponenteKitPreparado[], kitsVendidos: Decimal): Decimal {
    if (kitsVendidos.lessThanOrEqualTo(0)) return new Decimal(0);
    const total = componentes.reduce(
      (acc, c) => acc.plus(c.cantidadBase.times(c.costoUnitario)),
      new Decimal(0),
    );
    return total.div(kitsVendidos);
  }

  /**
   * Abona a un pedido/encargo lo que esta venta acaba de entregar.
   *
   * El pedido guarda `cantidadEntregada` por línea, así que una entrega parcial
   * —lo normal en una ferretería: llega parte del encargo y el cliente se lleva
   * eso— deja el pedido en PARCIAL con el resto pendiente, en vez de darlo por
   * cerrado. El pedido solo pasa a COMPLETADO cuando ya no queda nada por
   * entregar.
   *
   * Las cantidades se comparan en UDM BASE: el encargo pudo pedirse en bultos y
   * despacharse en unidades.
   */
  private async abonarPedido(
    pedidoId: string,
    lineasVenta: LineaPreparada[],
    tx: Prisma.TransactionClient,
  ) {
    const pedido = await tx.pedido.findUnique({
      where: { id: pedidoId },
      include: {
        lineas: {
          select: { id: true, productoId: true, udmId: true, cantidad: true, cantidadEntregada: true },
        },
      },
    });
    if (!pedido) return;

    const factores = await tx.productoUdm.findMany({
      where: { productoId: { in: [...new Set(pedido.lineas.map((l) => l.productoId))] } },
      select: { productoId: true, udmId: true, factor: true },
    });
    const factorDe = (productoId: string, udmId: string) => {
      const f = factores.find((x) => x.productoId === productoId && x.udmId === udmId);
      return f ? new Decimal(f.factor.toString()) : new Decimal(1);
    };

    // Lo despachado por esta venta, por producto y en UDM base.
    const despachado = new Map<string, Decimal>();
    for (const l of lineasVenta) {
      despachado.set(l.productoId, (despachado.get(l.productoId) ?? new Decimal(0)).plus(l.cantidadBase));
    }

    const { abonos, estado } = repartirEntrega(
      pedido.lineas.map((l) => ({
        id: l.id,
        productoId: l.productoId,
        factor: factorDe(l.productoId, l.udmId),
        cantidad: new Decimal(l.cantidad.toString()),
        cantidadEntregada: new Decimal(l.cantidadEntregada.toString()),
      })),
      despachado,
      pedido.estado,
    );

    for (const a of abonos) {
      await tx.pedidoLinea.update({
        where: { id: a.id },
        data: { cantidadEntregada: a.cantidadEntregada.toFixed(4) },
      });
    }
    if (estado) await tx.pedido.update({ where: { id: pedidoId }, data: { estado } });
  }

  /**
   * Repuestos que una orden de taller ya sacó del inventario, con el costo que
   * el taller congeló. Al cobrar la orden, esa cantidad se factura pero NO se
   * vuelve a descontar: el stock salió cuando el técnico usó la pieza.
   */
  private async consumidoEnServicio(ordenServicioId: string) {
    const materiales = await this.prisma.ordenServicioMaterial.findMany({
      where: { ordenServicioId },
      select: { productoId: true, cantidad: true, costoUnitario: true },
    });
    const mapa = new Map<string, { cantidad: Decimal; costoUnitario: Decimal }>();
    for (const m of materiales) {
      const acumulado = mapa.get(m.productoId);
      const cantidad = new Decimal(m.cantidad.toString());
      if (acumulado) {
        acumulado.cantidad = acumulado.cantidad.plus(cantidad);
      } else {
        mapa.set(m.productoId, { cantidad, costoUnitario: new Decimal(m.costoUnitario.toString()) });
      }
    }
    return mapa;
  }

  /**
   * Resuelve de qué lote y con qué series se despacha una línea.
   *
   * Reglas:
   *  - Producto con lote y sin lote indicado → se elige por **FEFO** (el que
   *    vence primero sale primero), que es lo que hace un bodeguero sensato.
   *  - No se parte una línea entre varios lotes: si ninguno alcanza, se avisa
   *    para que el cajero decida, en vez de repartir por su cuenta y dejar una
   *    trazabilidad que nadie pidió.
   *  - Producto con serie → hay que decir exactamente cuáles se entregan, y
   *    deben ser tantas como unidades vendidas.
   */
  private async resolverTrazabilidad(
    producto: { id: string; nombre: string; manejaLote: boolean; manejaSerie: boolean },
    // Estructural en vez de `LineaVentaDto`: los componentes de un kit no
    // vienen de una línea del POS y solo aportan estos dos campos (vacíos).
    linea: { loteId?: string; serieIds?: string[] },
    bodegaId: string,
    cantidadBase: Decimal,
  ): Promise<{ loteId?: string; serieIds?: string[] }> {
    let loteId: string | undefined;
    if (linea.loteId && !producto.manejaLote) {
      throw new BadRequestException(`${producto.nombre} no maneja lotes; no se puede indicar uno`);
    }
    if (producto.manejaLote) {
      if (linea.loteId) {
        await this.lotes.verificarSaldoLote(linea.loteId, bodegaId, cantidadBase);
        loteId = linea.loteId;
      } else {
        const disponibles = await this.lotes.lotesDisponibles(producto.id, bodegaId);
        const elegido = disponibles.find((l) =>
          new Decimal(l.disponible).greaterThanOrEqualTo(cantidadBase),
        );
        if (!elegido) {
          throw new ConflictException(
            disponibles.length
              ? `Ningún lote de ${producto.nombre} tiene ${cantidadBase.toString()} en esta bodega; hay que despachar en líneas separadas por lote.`
              : `${producto.nombre} maneja lotes y no hay ninguno con saldo en esta bodega.`,
          );
        }
        loteId = elegido.id;
      }
    }

    let serieIds: string[] | undefined;
    if (linea.serieIds?.length && !producto.manejaSerie) {
      throw new BadRequestException(`${producto.nombre} no maneja series; no se pueden indicar`);
    }
    if (producto.manejaSerie) {
      const ids = [...new Set(linea.serieIds ?? [])];
      if (!ids.length) {
        throw new BadRequestException(`${producto.nombre} maneja series: indique cuáles se entregan`);
      }
      if (!cantidadBase.equals(ids.length)) {
        throw new BadRequestException(
          `Se venden ${cantidadBase.toString()} unidades de ${producto.nombre} pero se indicaron ${ids.length} series`,
        );
      }
      await this.lotes.validarSeriesParaVenta(producto.id, bodegaId, ids);
      serieIds = ids;
    }

    return { loteId, serieIds };
  }

  private async convertirABase(productoId: string, udmId: string, cantidad: Decimal): Promise<Decimal> {
    const udm = await this.prisma.productoUdm.findUnique({
      where: { productoId_udmId: { productoId, udmId } },
    });
    if (!udm) throw new BadRequestException('UDM no válida para el producto');
    return cantidad.times(udm.factor.toString());
  }

  private async precioDeLista(
    productoId: string,
    listaId: string | null,
    udmId: string,
    nombre: string,
  ): Promise<Decimal> {
    if (listaId) {
      const precio = await this.prisma.precioProducto.findUnique({
        where: { productoId_listaId_udmId: { productoId, listaId, udmId } },
      });
      if (precio) return new Decimal(precio.precio.toString());
    }
    // Fallback (misma regla que InventarioService.resolverPrecios): precio base
    // del producto escalado por el factor de la UDM elegida.
    const [producto, udm] = await Promise.all([
      this.prisma.producto.findUnique({ where: { id: productoId }, select: { precioVenta: true } }),
      this.prisma.productoUdm.findUnique({ where: { productoId_udmId: { productoId, udmId } } }),
    ]);
    if (producto && udm) {
      return new Decimal(producto.precioVenta.toString()).times(udm.factor.toString());
    }
    throw new BadRequestException(
      `Sin precio para "${nombre}" en la UDM seleccionada; envíe precioUnitario o configure la lista de precios.`,
    );
  }

  private async costoSnapshot(productoId: string, bodegaId: string): Promise<Decimal> {
    const saldo = await this.prisma.saldoInventario.findUnique({
      where: { productoId_bodegaId: { productoId, bodegaId } },
    });
    return saldo ? new Decimal(saldo.costoPromedio.toString()) : new Decimal(0);
  }

  private async listaPorDefecto(): Promise<string | null> {
    const lista = await this.prisma.listaPrecio.findFirst({ where: { esDefault: true } });
    return lista?.id ?? null;
  }

  /**
   * Ajuste por redondeo COP. Solo aplica a ventas de contado pagadas en efectivo
   * a las que les falta menos de un paso de redondeo (p.ej. total 47.617 y el
   * cajero recibió 47.600). Devuelve la línea de ajuste, o null si no aplica.
   */
  private async ajusteRedondeo(
    dto: CrearVentaDto,
    aCobrar: Decimal,
    pagos: { metodo: string; monto: number; referencia?: string }[],
  ) {
    if (dto.esCredito || pagos.length === 0) return null;
    if (!pagos.some((p) => p.metodo === 'EFECTIVO')) return null;

    const pagado = pagos.reduce((acc, p) => acc.plus(p.monto), new Decimal(0));
    const faltante = aCobrar.minus(pagado);
    if (faltante.lessThanOrEqualTo(0)) return null;

    const empresa = await this.prisma.configuracionEmpresa.findFirst({
      select: { redondeoCop: true },
    });
    const paso = new Decimal(empresa?.redondeoCop ?? 0);
    if (paso.lessThanOrEqualTo(0) || faltante.greaterThanOrEqualTo(paso)) return null;

    return {
      metodo: 'OTRO' as const,
      monto: faltante.toDecimalPlaces(2).toNumber(),
      referencia: 'Ajuste al peso (redondeo COP)',
    };
  }

  /**
   * Determina el monto a crédito y valida el cupo (RF-CLI-02).
   * `aCobrar` es el total MENOS las retenciones: es lo que el cliente debe de
   * verdad, y por tanto lo que puede quedar a crédito.
   */
  private resolverCredito(
    dto: CrearVentaDto,
    aCobrar: Decimal,
    pagado: Decimal,
    tercero: { id: string; bloqueado: boolean; limiteCredito: Prisma.Decimal; saldoCartera: Prisma.Decimal } | null,
  ): Decimal {
    const faltante = aCobrar.minus(pagado);

    if (!dto.esCredito) {
      if (faltante.greaterThan(0)) {
        throw new BadRequestException(
          `Pago insuficiente: a cobrar ${aCobrar.toFixed(2)}, pagado ${pagado.toFixed(2)}.`,
        );
      }
      return new Decimal(0);
    }

    const montoCredito = Decimal.max(faltante, new Decimal(0));
    if (montoCredito.lessThanOrEqualTo(0)) return new Decimal(0);

    if (!tercero) {
      throw new BadRequestException('No se puede vender a crédito a consumidor final.');
    }
    if (tercero.bloqueado) {
      throw new ForbiddenException('Cliente bloqueado para crédito (mora o cupo).');
    }
    const limite = new Decimal(tercero.limiteCredito.toString());
    const saldo = new Decimal(tercero.saldoCartera.toString());
    if (limite.greaterThan(0) && saldo.plus(montoCredito).greaterThan(limite)) {
      throw new ForbiddenException(
        `Crédito supera el cupo: cupo ${limite.toFixed(2)}, usado ${saldo.toFixed(2)}, nuevo ${montoCredito.toFixed(2)}.`,
      );
    }
    return montoCredito;
  }

  private estadoFactura(aCobrar: Decimal, pagado: Decimal, montoCredito: Decimal): EstadoFactura {
    if (montoCredito.lessThanOrEqualTo(0)) return EstadoFactura.PAGADA;
    if (pagado.lessThanOrEqualTo(0)) return EstadoFactura.CREDITO;
    return EstadoFactura.PARCIAL;
  }
}
