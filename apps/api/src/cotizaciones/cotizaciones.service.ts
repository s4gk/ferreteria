import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ClasificacionIva, Prisma } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { NotificacionesService } from '../notificaciones/notificaciones.service';
import { CrearCotizacionDto } from './dto/cotizaciones.dto';
import { construirPdfCotizacion } from './cotizacion-pdf';

const DIAS_VALIDEZ_DEFAULT = 15;

/** Tope del listado por período: la pantalla pagina en el cliente. */
const TOPE_LISTADO = 500;

/** Línea con su producto: lo que `obtener` incluye y `desglose` necesita. */
type LineaConProducto = Prisma.CotizacionLineaGetPayload<{
  include: { producto: true };
}>;

/**
 * `2026-08-27` → el primer (o el último) instante de ESE día en la hora del
 * servidor. `new Date('2026-08-27')` sería medianoche UTC, que en Colombia
 * (UTC-5) cae el día anterior a las 7 p. m.
 */
function diaLocal(fecha: string, borde: 'inicio' | 'fin'): Date {
  const soloFecha = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  if (!soloFecha) return new Date(fecha);
  const [, a, m, d] = soloFecha;
  return borde === 'inicio'
    ? new Date(Number(a), Number(m) - 1, Number(d), 0, 0, 0, 0)
    : new Date(Number(a), Number(m) - 1, Number(d), 23, 59, 59, 999);
}

/** Teléfono a E.164 sin '+': solo dígitos, con 57 delante si son 10. */
function normalizarTelefono(tel?: string | null): string | null {
  if (!tel) return null;
  const d = tel.replace(/\D/g, '');
  if (!d) return null;
  return d.length === 10 ? `57${d}` : d;
}

const COP = new Intl.NumberFormat('es-CO', {
  style: 'currency',
  currency: 'COP',
  maximumFractionDigits: 0,
});
const formatearCop = (v: unknown) => COP.format(Number(v) || 0);

/** Tarifa IVA de referencia para el total de la cotización (no es liquidación fiscal). */
function tarifaIva(clas: ClasificacionIva): Decimal {
  if (clas === ClasificacionIva.GRAVADO_5) return new Decimal('0.05');
  if (clas === ClasificacionIva.EXENTO || clas === ClasificacionIva.EXCLUIDO) return new Decimal(0);
  return new Decimal('0.19');
}

/**
 * Cotizaciones: documento NO fiscal. No descuenta stock, no va a la DIAN, no
 * requiere pago. Tiene vigencia y se puede convertir en venta (la venta que la
 * referencia marca la cotización como CONVERTIDA — ver VentasService).
 */
@Injectable()
export class CotizacionesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificaciones: NotificacionesService,
  ) {}

  async crear(dto: CrearCotizacionDto) {
    if (dto.terceroId) {
      const t = await this.prisma.tercero.findUnique({ where: { id: dto.terceroId } });
      if (!t) throw new NotFoundException('Cliente no encontrado');
    }

    // Resolver precio (o el de venta del producto) y calcular total con IVA de referencia.
    const productos = await this.prisma.producto.findMany({
      where: { id: { in: dto.lineas.map((l) => l.productoId) } },
      select: { id: true, precioVenta: true, clasificacionIva: true, activo: true },
    });
    const byId = new Map(productos.map((p) => [p.id, p]));

    let total = new Decimal(0);
    const lineas = dto.lineas.map((l) => {
      const p = byId.get(l.productoId);
      if (!p) throw new BadRequestException(`Producto ${l.productoId} no existe`);
      const precio = new Decimal(l.precioUnitario ?? p.precioVenta.toString());
      const cantidad = new Decimal(l.cantidad);
      const descuento = new Decimal(l.descuento ?? 0);
      const base = precio.times(cantidad).minus(descuento);
      const iva = base.times(tarifaIva(p.clasificacionIva));
      total = total.plus(base).plus(iva);
      return {
        productoId: l.productoId,
        udmId: l.udmId,
        cantidad: cantidad.toFixed(4),
        precioUnitario: precio.toFixed(2),
        descuento: descuento.toFixed(2),
      };
    });

    const validaHasta = new Date();
    validaHasta.setDate(validaHasta.getDate() + (dto.diasValidez ?? DIAS_VALIDEZ_DEFAULT));

    /*
     * El consecutivo sale del ÚLTIMO número, no de `count() + 1`.
     *
     * Con el conteo bastaba con que se borrara una cotización para que la
     * siguiente reestrenara un número ya usado y la creación reventara con un
     * choque de clave única — le pasó a la demo el 2026-09-06. Dos cajeros
     * cotizando a la vez daban el mismo problema.
     *
     * Ni así queda serializado —dos procesos pueden leer el mismo máximo—, así
     * que el choque se reintenta en vez de subírsele al cajero: es un consecutivo
     * interno, no la numeración de la DIAN, y volver a intentarlo es correcto.
     */
    for (let intento = 0; ; intento++) {
      const ultima = await this.prisma.cotizacion.findFirst({
        orderBy: { numero: 'desc' },
        select: { numero: true },
      });
      const siguiente = (Number(ultima?.numero.replace(/\D/g, '')) || 0) + 1 + intento;
      try {
        return await this.prisma.cotizacion.create({
          data: {
            numero: `COT-${String(siguiente).padStart(5, '0')}`,
            terceroId: dto.terceroId || null,
            validaHasta,
            total: total.toFixed(2),
            lineas: { create: lineas },
          },
          include: { tercero: { select: { nombre: true } }, lineas: true },
        });
      } catch (e) {
        const choque = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
        if (!choque || intento >= 5) throw e;
      }
    }
  }

  /**
   * Listado para la pantalla de cotizaciones.
   *
   * El período es opcional: sin él responde lo de siempre (las últimas 100), que
   * es lo que espera quien ya consumía este endpoint.
   */
  async listar(desde?: string, hasta?: string, limite?: string) {
    const take = Math.min(Math.max(Number(limite) || 100, 1), TOPE_LISTADO);
    const rango: { gte?: Date; lte?: Date } = {};
    if (desde) rango.gte = diaLocal(desde, 'inicio');
    if (hasta) rango.lte = diaLocal(hasta, 'fin');

    const cotizaciones = await this.prisma.cotizacion.findMany({
      where: rango.gte || rango.lte ? { creadoEn: rango } : undefined,
      orderBy: { creadoEn: 'desc' },
      take,
      include: {
        // El documento entra en el buscador: se pregunta por «la cotización del
        // 900.412.556» tanto como por el nombre del cliente.
        tercero: { select: { nombre: true, documento: true } },
        _count: { select: { lineas: true } },
        // Solo el nombre y el SKU, para que «¿a quién le cotizamos cemento?»
        // se pueda contestar desde el buscador de la lista. No se pinta: es
        // material de búsqueda, y por eso viaja aplanado en `productos`.
        lineas: { select: { producto: { select: { nombre: true, sku: true } } } },
        factura: {
          select: { id: true, documentoFiscal: { select: { prefijo: true, numero: true } } },
        },
      },
    });
    const ahora = new Date();
    return cotizaciones.map((c) => ({
      id: c.id,
      numero: c.numero,
      cliente: c.tercero?.nombre ?? 'Consumidor final',
      documento: c.tercero?.documento ?? null,
      total: c.total.toString(),
      creadoEn: c.creadoEn,
      validaHasta: c.validaHasta,
      items: c._count.lineas,
      // Lo cotizado, en una sola cadena para el buscador de la pantalla.
      productos: c.lineas.map((l) => `${l.producto.nombre} ${l.producto.sku}`).join(' · '),
      // VENCIDA derivada si pasó la vigencia y sigue VIGENTE.
      estado:
        c.estado === 'VIGENTE' && c.validaHasta < ahora ? 'VENCIDA' : c.estado,
      convertida: !!c.factura,
      facturaId: c.factura?.id ?? null,
      // Número fiscal de la venta que la cerró: sin él, «convertida» no dice en
      // qué factura quedó y toca ir a buscarla a mano.
      facturaNumero:
        c.factura?.documentoFiscal?.numero != null
          ? `${c.factura.documentoFiscal.prefijo ?? ''}${c.factura.documentoFiscal.numero}`
          : null,
    }));
  }

  /** Detalle con líneas + producto/UDM, para recargar en el POS al convertir. */
  async obtener(id: string) {
    const c = await this.prisma.cotizacion.findUnique({
      where: { id },
      include: {
        tercero: {
          select: { id: true, nombre: true, documento: true, telefono: true, email: true },
        },
        lineas: {
          include: {
            producto: { include: { udms: { include: { udm: true } }, categoria: true } },
          },
        },
      },
    });
    if (!c) throw new NotFoundException('Cotización no encontrada');
    // El desglose viaja con el detalle para que la pantalla NO lo recalcule por
    // su cuenta: si lo hiciera, el día que cambie una tarifa el panel y el PDF
    // enseñarían cifras distintas del mismo documento.
    return { ...c, resumen: this.desglose(c.lineas) };
  }

  /**
   * Subtotal, descuento e IVA a partir de las líneas.
   *
   * `Cotizacion` solo persiste el `total`, así que el desglose se REHACE aquí —
   * un documento que enseñe un subtotal y un IVA que no sumen su total es peor
   * que no enseñarlos. La tarifa sale del mismo `tarifaIva` que usó `crear`.
   */
  private desglose(lineas: LineaConProducto[]) {
    let subtotal = new Decimal(0);
    let descuentoTotal = new Decimal(0);
    let ivaTotal = new Decimal(0);

    const detalle = lineas.map((l) => {
      const cantidad = new Decimal(l.cantidad.toString());
      const precio = new Decimal(l.precioUnitario.toString());
      const descuento = new Decimal(l.descuento.toString());
      const tarifa = tarifaIva(l.producto.clasificacionIva);
      const base = precio.times(cantidad).minus(descuento);
      const iva = base.times(tarifa);

      subtotal = subtotal.plus(precio.times(cantidad));
      descuentoTotal = descuentoTotal.plus(descuento);
      ivaTotal = ivaTotal.plus(iva);

      return {
        descripcion: l.producto.nombre,
        sku: l.producto.sku,
        cantidad: cantidad.toNumber(),
        precioUnitario: precio.toNumber(),
        descuento: descuento.toNumber(),
        ivaPct: tarifa.times(100).toNumber(),
        total: base.plus(iva).toNumber(),
      };
    });

    return {
      lineas: detalle,
      subtotal: subtotal.toFixed(2),
      descuentoTotal: descuentoTotal.toFixed(2),
      ivaTotal: ivaTotal.toFixed(2),
    };
  }

  /**
   * Mueve la vigencia de una cotización que sigue viva.
   *
   * Es la salida natural de una que vence mañana: el cliente todavía la está
   * pensando y volver a cotizar lo mismo le cambiaría el número al documento
   * que ya tiene en la mano. Una CONVERTIDA o ANULADA no se toca: ya cerró.
   */
  async ampliarValidez(id: string, dias: number) {
    const c = await this.prisma.cotizacion.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Cotización no encontrada');
    if (c.estado === 'CONVERTIDA' || c.estado === 'ANULADA') {
      throw new BadRequestException(
        c.estado === 'CONVERTIDA'
          ? 'Esta cotización ya se convirtió en venta.'
          : 'Esta cotización está anulada.',
      );
    }
    if (!Number.isFinite(dias) || dias < 1 || dias > 180) {
      throw new BadRequestException('Los días de validez van de 1 a 180.');
    }
    // Se cuenta desde HOY, no desde el vencimiento anterior: si venció hace un
    // mes, sumarle días a esa fecha la dejaría vencida igual.
    const validaHasta = new Date();
    validaHasta.setDate(validaHasta.getDate() + dias);
    return this.prisma.cotizacion.update({
      where: { id },
      data: { validaHasta, estado: 'VIGENTE' },
      select: { id: true, numero: true, validaHasta: true, estado: true },
    });
  }

  /**
   * Saca la cotización de circulación sin borrarla.
   *
   * No se borra por dos razones: el número ya salió de la ferretería en un PDF
   * que el cliente tiene, y la numeración es correlativa —un hueco en la serie
   * no se puede explicar después. Queda ANULADA, que es un estado que el POS ya
   * respeta al convertir (`ventas.service`) y que `ampliarValidez` no revive.
   *
   * Una VENCIDA sí se puede anular: es la forma de limpiar la lista de
   * documentos muertos que nadie va a retomar. Una CONVERTIDA no, porque lo que
   * hay que anular en ese caso es la factura, no el papel que la originó.
   */
  async anular(id: string) {
    const c = await this.prisma.cotizacion.findUnique({
      where: { id },
      include: { factura: { select: { id: true } } },
    });
    if (!c) throw new NotFoundException('Cotización no encontrada');
    if (c.estado === 'ANULADA') {
      throw new BadRequestException('Esta cotización ya está anulada.');
    }
    if (c.estado === 'CONVERTIDA' || c.factura) {
      throw new BadRequestException(
        'Ya se convirtió en venta: hay que anular la factura, no la cotización.',
      );
    }
    return this.prisma.cotizacion.update({
      where: { id },
      data: { estado: 'ANULADA' },
      select: { id: true, numero: true, estado: true },
    });
  }

  /**
   * Manda la cotización al cliente por WhatsApp o correo.
   *
   * OJO: el puerto de notificaciones es de TEXTO —no lleva adjuntos—, así que
   * viaja el resumen y no el PDF. Quien lo necesite lo descarga y lo adjunta.
   * Que salga el PDF por aquí es trabajo del adaptador, no de esta pantalla.
   */
  async enviar(id: string, canal: 'email' | 'whatsapp', destinoManual?: string) {
    const c = await this.obtener(id);
    const empresa = await this.prisma.configuracionEmpresa.findUnique({
      where: { id: 'singleton' },
    });
    const destino =
      canal === 'email'
        ? destinoManual || c.tercero?.email
        : normalizarTelefono(destinoManual || c.tercero?.telefono);
    if (!destino) {
      throw new BadRequestException(
        canal === 'email'
          ? 'El cliente no tiene correo; indícalo.'
          : 'El cliente no tiene teléfono; indícalo.',
      );
    }

    const razon = empresa?.razonSocial ?? 'Ferretería';
    const cuerpo = [
      `${razon} · Cotización ${c.numero}`,
      `Total: ${formatearCop(c.total.toString())}`,
      `Válida hasta el ${c.validaHasta.toLocaleDateString('es-CO')}`,
      'Quedamos atentos.',
    ].join('\n');

    // Que el proveedor rechace NO es un fallo del servidor: WhatsApp solo deja
    // escribir dentro de las 24 h siguientes al último mensaje del cliente, y
    // eso pasa a diario. Devolverlo como 500 dejaba a la pantalla sin saber por
    // qué no salió; así puede decírselo a quien está al frente.
    try {
      const resultado = await this.notificaciones.enviar({
        canal,
        destino,
        asunto: `Cotización ${c.numero} · ${razon}`,
        cuerpo,
      });
      return { ...resultado, numero: c.numero };
    } catch (e) {
      return {
        ok: false,
        simulado: false,
        proveedor: canal,
        destino,
        mensaje: (e as Error).message,
        numero: c.numero,
      };
    }
  }

  /**
   * Arma el PDF de una cotización ya guardada.
   *
   * Los importes se REHACEN aquí desde las líneas en vez de guardarse
   * desglosados: `Cotizacion` solo persiste el `total`, y un PDF que enseñe un
   * subtotal y un IVA que no sumen ese total es peor que no enseñarlos. La
   * tarifa sale del mismo `tarifaIva` que usó `crear`, así que ambos coinciden.
   */
  async pdf(id: string): Promise<{ archivo: Buffer; nombre: string; numero: string }> {
    const c = await this.obtener(id);
    const empresa = await this.prisma.configuracionEmpresa.findUnique({ where: { id: 'singleton' } });
    const { lineas, subtotal, descuentoTotal, ivaTotal } = c.resumen;

    const archivo = construirPdfCotizacion({
      numero: c.numero,
      creadaEn: c.creadoEn,
      validaHasta: c.validaHasta,
      cliente: c.tercero?.nombre ?? null,
      empresa: {
        razonSocial: empresa?.razonSocial ?? 'Ferretería',
        nit: empresa?.nit ?? '',
        dv: empresa?.dv ?? null,
        direccion: empresa?.direccion ?? null,
        telefono: empresa?.telefono ?? null,
        email: empresa?.email ?? null,
      },
      lineas,
      subtotal: Number(subtotal),
      descuentoTotal: Number(descuentoTotal),
      ivaTotal: Number(ivaTotal),
      total: new Decimal(c.total.toString()).toNumber(),
    });

    return { archivo, nombre: `${c.numero}.pdf`, numero: c.numero };
  }
}
