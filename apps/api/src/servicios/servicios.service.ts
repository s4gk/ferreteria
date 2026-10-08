import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EstadoGarantia, EstadoOrdenServicio, EstadoSerie, Prisma, TipoMovimiento } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { KardexService } from '../inventario/kardex.service';
import { LotesService } from '../inventario/lotes.service';
import {
  ActualizarGarantiaDto,
  ActualizarOrdenServicioDto,
  AgregarManoObraDto,
  AgregarMaterialDto,
  AnularOrdenDto,
  CrearGarantiaDto,
  CrearOrdenServicioDto,
} from './dto/servicios.dto';

/** Campos del producto que el carrito del POS necesita para cobrar una línea. */
const PRODUCTO_POS = {
  id: true,
  sku: true,
  nombre: true,
  codigoBarras: true,
  precioVenta: true,
  clasificacionIva: true,
  esServicio: true,
  manejaLote: true,
  manejaSerie: true,
} as const;

/** Estados en los que la orden ya se puede cobrar (el trabajo está hecho). */
const SERVICIOS_COBRABLES: EstadoOrdenServicio[] = [
  EstadoOrdenServicio.TERMINADA,
  EstadoOrdenServicio.ENTREGADA,
  EstadoOrdenServicio.CERRADA,
];

/**
 * SERVICIOS TÉCNICOS — el taller de la ferretería.
 *
 * Una orden de servicio recorre: RECIBIDA → EN_DIAGNOSTICO → EN_REPARACION
 * (con paradas en ESPERA_REPUESTO) → TERMINADA → ENTREGADA → CERRADA.
 *
 * Lo que la hace algo más que una lista de tareas:
 *  - los **repuestos salen del inventario de verdad** (kardex, con su costo
 *    congelado en la orden), así que el taller no es un agujero por donde el
 *    stock desaparece sin registro;
 *  - si el equipo lo vendimos nosotros, la orden se liga a la **serie**, y de
 *    ahí sale la garantía: se sabe qué unidad es, cuándo se vendió y a quién.
 *
 * El cobro se hace por el POS: `GET /servicios/:id/cobro` arma las líneas
 * (repuestos a precio de venta + mano de obra contra un producto de servicio) y
 * la venta se crea con `ordenServicioId`, que liga la factura a la orden y evita
 * volver a descontar los repuestos del inventario.
 */
@Injectable()
export class ServiciosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kardex: KardexService,
    private readonly lotes: LotesService,
  ) {}

  /**
   * Transiciones permitidas. Se declaran explícitas en vez de dejar que la UI
   * mande cualquier estado: una orden ENTREGADA no puede volver a reparación
   * sin dejar rastro, y una CERRADA no se toca más.
   */
  private static readonly TRANSICIONES: Record<EstadoOrdenServicio, EstadoOrdenServicio[]> = {
    RECIBIDA: [EstadoOrdenServicio.EN_DIAGNOSTICO, EstadoOrdenServicio.ANULADA],
    EN_DIAGNOSTICO: [
      EstadoOrdenServicio.EN_REPARACION,
      EstadoOrdenServicio.TERMINADA, // no tenía arreglo o no requería reparación
      EstadoOrdenServicio.ANULADA,
    ],
    EN_REPARACION: [
      EstadoOrdenServicio.ESPERA_REPUESTO,
      EstadoOrdenServicio.TERMINADA,
      EstadoOrdenServicio.ANULADA,
    ],
    ESPERA_REPUESTO: [EstadoOrdenServicio.EN_REPARACION, EstadoOrdenServicio.ANULADA],
    TERMINADA: [EstadoOrdenServicio.ENTREGADA, EstadoOrdenServicio.EN_REPARACION],
    ENTREGADA: [EstadoOrdenServicio.CERRADA],
    CERRADA: [],
    ANULADA: [],
  };

  /** Estados en los que la orden ya no admite cambios de contenido. */
  private static readonly FINALIZADOS: EstadoOrdenServicio[] = [
    EstadoOrdenServicio.ENTREGADA,
    EstadoOrdenServicio.CERRADA,
    EstadoOrdenServicio.ANULADA,
  ];

  private async siguienteNumero(tx: Prisma.TransactionClient) {
    const n = await tx.ordenServicio.count();
    return `OS-${String(n + 1).padStart(6, '0')}`;
  }

  // ─────────────────────────── Órdenes ───────────────────────────

  async crear(dto: CrearOrdenServicioDto) {
    const tercero = await this.prisma.tercero.findUnique({ where: { id: dto.terceroId } });
    if (!tercero) throw new NotFoundException('Cliente no encontrado');

    if (dto.tecnicoId) {
      const tecnico = await this.prisma.empleado.findUnique({ where: { id: dto.tecnicoId } });
      if (!tecnico) throw new NotFoundException('Técnico no encontrado');
    }

    let serie = null;
    if (dto.serieId) {
      serie = await this.prisma.serie.findUnique({ where: { id: dto.serieId } });
      if (!serie) throw new NotFoundException('Serie no encontrada');
    }

    const orden = await this.prisma.$transaction(async (tx) => {
      const creada = await tx.ordenServicio.create({
        data: {
          numero: await this.siguienteNumero(tx),
          terceroId: dto.terceroId,
          tecnicoId: dto.tecnicoId,
          equipo: dto.equipo,
          problemaReportado: dto.problemaReportado,
          estado: EstadoOrdenServicio.RECIBIDA,
        },
      });

      // Si el equipo es una unidad nuestra, se abre la garantía y la serie queda
      // marcada: así no se puede "vender" ni dar de baja algo que está en taller.
      if (serie) {
        await tx.garantiaRma.create({
          data: {
            ordenServicioId: creada.id,
            serieId: serie.id,
            estado: EstadoGarantia.ABIERTA,
            descripcion: dto.problemaReportado,
          },
        });
        await tx.serie.update({ where: { id: serie.id }, data: { estado: EstadoSerie.EN_GARANTIA } });
      }

      return creada;
    });

    return this.obtener(orden.id);
  }

  async listar(filtros: { estado?: EstadoOrdenServicio; q?: string }) {
    const where: Prisma.OrdenServicioWhereInput = {};
    if (filtros.estado) where.estado = filtros.estado;
    if (filtros.q) {
      where.OR = [
        { numero: { contains: filtros.q, mode: 'insensitive' } },
        { equipo: { contains: filtros.q, mode: 'insensitive' } },
        { tercero: { nombre: { contains: filtros.q, mode: 'insensitive' } } },
        { tercero: { documento: { contains: filtros.q, mode: 'insensitive' } } },
      ];
    }

    const ordenes = await this.prisma.ordenServicio.findMany({
      where,
      include: {
        tercero: { select: { id: true, nombre: true, documento: true, telefono: true } },
        tecnico: { select: { id: true, nombre: true } },
        materiales: { select: { cantidad: true, costoUnitario: true } },
        manoObra: { select: { horas: true, valorHora: true } },
        garantia: { select: { id: true, estado: true } },
      },
      orderBy: { creadoEn: 'desc' },
      take: 300,
    });

    return ordenes.map((o) => ({
      id: o.id,
      numero: o.numero,
      estado: o.estado,
      equipo: o.equipo,
      problemaReportado: o.problemaReportado,
      cliente: o.tercero,
      tecnico: o.tecnico,
      garantia: o.garantia,
      creadoEn: o.creadoEn,
      actualizadoEn: o.actualizadoEn,
      ...this.totales(o.materiales, o.manoObra),
    }));
  }

  private totales(
    materiales: Array<{ cantidad: Prisma.Decimal; costoUnitario: Prisma.Decimal }>,
    manoObra: Array<{ horas: Prisma.Decimal; valorHora: Prisma.Decimal }>,
  ) {
    const totalMateriales = materiales.reduce(
      (acc, m) => acc.plus(new Decimal(m.cantidad.toString()).times(m.costoUnitario.toString())),
      new Decimal(0),
    );
    const totalManoObra = manoObra.reduce(
      (acc, m) => acc.plus(new Decimal(m.horas.toString()).times(m.valorHora.toString())),
      new Decimal(0),
    );
    return {
      totalMateriales: totalMateriales.toNumber(),
      totalManoObra: totalManoObra.toNumber(),
      total: totalMateriales.plus(totalManoObra).toNumber(),
    };
  }

  async obtener(id: string) {
    const o = await this.prisma.ordenServicio.findUnique({
      where: { id },
      include: {
        tercero: { select: { id: true, nombre: true, documento: true, telefono: true, email: true } },
        tecnico: { select: { id: true, nombre: true } },
        materiales: { include: { producto: { select: { id: true, sku: true, nombre: true } } } },
        manoObra: true,
        garantia: { include: { serie: { select: { id: true, numeroserie: true, estado: true } } } },
      },
    });
    if (!o) throw new NotFoundException('Orden de servicio no encontrada');

    return {
      id: o.id,
      numero: o.numero,
      estado: o.estado,
      equipo: o.equipo,
      problemaReportado: o.problemaReportado,
      diagnostico: o.diagnostico,
      cliente: o.tercero,
      tecnico: o.tecnico,
      facturaId: o.facturaId,
      cobrable: SERVICIOS_COBRABLES.includes(o.estado) && !o.facturaId,
      creadoEn: o.creadoEn,
      actualizadoEn: o.actualizadoEn,
      siguientesEstados: ServiciosService.TRANSICIONES[o.estado],
      materiales: o.materiales.map((m) => ({
        id: m.id,
        producto: m.producto,
        cantidad: new Decimal(m.cantidad.toString()).toNumber(),
        costoUnitario: new Decimal(m.costoUnitario.toString()).toNumber(),
        subtotal: new Decimal(m.cantidad.toString()).times(m.costoUnitario.toString()).toNumber(),
      })),
      manoObra: o.manoObra.map((m) => ({
        id: m.id,
        descripcion: m.descripcion,
        horas: new Decimal(m.horas.toString()).toNumber(),
        valorHora: new Decimal(m.valorHora.toString()).toNumber(),
        subtotal: new Decimal(m.horas.toString()).times(m.valorHora.toString()).toNumber(),
      })),
      garantia: o.garantia && {
        id: o.garantia.id,
        estado: o.garantia.estado,
        descripcion: o.garantia.descripcion,
        serie: o.garantia.serie && { id: o.garantia.serie.id, numeroSerie: o.garantia.serie.numeroserie, estado: o.garantia.serie.estado },
      },
      ...this.totales(o.materiales, o.manoObra),
    };
  }

  /** Lista de precios general, para el cliente que no tiene una asignada. */
  private async listaPorDefecto(): Promise<string | null> {
    const lista = await this.prisma.listaPrecio.findFirst({ where: { esDefault: true } });
    return lista?.id ?? null;
  }

  /**
   * Propuesta de cobro de la orden: qué se le factura al cliente y por cuánto.
   *
   * Son dos cosas distintas:
   *  - los **repuestos**, que ya salieron del inventario cuando el técnico los
   *    usó, y aquí se cobran a precio de venta (en la orden solo estaba el costo);
   *  - la **mano de obra**, que no es una mercancía: se factura contra un
   *    producto marcado como servicio (sin existencias).
   *
   * El POS carga estas líneas y cobra con `POST /ventas` mandando
   * `ordenServicioId`; el backend se encarga de no descontar el stock otra vez.
   */
  async cobro(id: string) {
    const orden = await this.prisma.ordenServicio.findUnique({
      where: { id },
      include: {
        tercero: { select: { id: true, nombre: true, documento: true, listaPrecioId: true } },
        materiales: { include: { producto: { select: PRODUCTO_POS } } },
        manoObra: true,
      },
    });
    if (!orden) throw new NotFoundException('Orden de servicio no encontrada');

    const productoIds = orden.materiales.map((m) => m.productoId);
    const servicio = await this.productoDeManoObra();
    if (servicio) productoIds.push(servicio.id);

    const udms = await this.prisma.productoUdm.findMany({
      where: { productoId: { in: productoIds }, esBase: true },
      include: { udm: { select: { id: true, codigo: true } } },
    });
    const udmBase = new Map(udms.map((u) => [u.productoId, u]));

    /*
      Precio por LISTA del cliente, igual que en el POS.

      Antes esto cobraba `producto.precioVenta` a secas, así que al mayorista o
      al contratista se le proponía precio de mostrador: la orden de taller era
      el único sitio del sistema donde la lista de precios del cliente no
      contaba. Peor todavía, `POST /ventas` SÍ resuelve el precio autoritativo
      por lista, así que la propuesta y lo que terminaba cobrando el POS podían
      no coincidir.

      Se resuelve en UNA consulta para no pegarle a la base por cada repuesto.
    */
    const listaId = orden.tercero?.listaPrecioId ?? (await this.listaPorDefecto());
    const preciosLista = listaId
      ? await this.prisma.precioProducto.findMany({
          where: {
            listaId,
            productoId: { in: productoIds },
            udmId: { in: [...udmBase.values()].map((u) => u.udmId) },
          },
          select: { productoId: true, udmId: true, precio: true },
        })
      : [];
    const porProductoUdm = new Map(
      preciosLista.map((p) => [`${p.productoId}|${p.udmId}`, new Decimal(p.precio.toString())]),
    );

    // El POS mete estas líneas al carrito tal cual, así que cada una viaja con
    // el producto completo (unidades, clasificación de IVA…).
    type LineaCobro = {
      tipo: 'repuesto' | 'mano_obra';
      productoId: string;
      sku: string;
      nombre: string;
      udmId: string;
      udm: string;
      cantidad: number;
      precioUnitario: number;
      subtotal: number;
      producto: Record<string, unknown>;
    };
    const lineas: LineaCobro[] = [];

    const conUdms = (producto: Record<string, unknown>, base: { udmId: string; udm: { id: string; codigo: string } }) => ({
      ...producto,
      udms: [{ esBase: true, factor: '1', udm: base.udm }],
    });

    for (const m of orden.materiales) {
      const base = udmBase.get(m.productoId);
      if (!base) continue;
      const cantidad = new Decimal(m.cantidad.toString()).toNumber();
      // La UDM de la propuesta es siempre la base (factor 1), así que el
      // respaldo es el precio base tal cual, sin escalar.
      const precio = (
        porProductoUdm.get(`${m.productoId}|${base.udmId}`) ??
        new Decimal(m.producto.precioVenta.toString())
      ).toNumber();
      lineas.push({
        tipo: 'repuesto',
        productoId: m.productoId,
        sku: m.producto.sku,
        nombre: m.producto.nombre,
        udmId: base.udmId,
        udm: base.udm.codigo,
        cantidad,
        precioUnitario: precio,
        subtotal: cantidad * precio,
        producto: conUdms(m.producto, base),
      });
    }

    const baseServicio = servicio ? udmBase.get(servicio.id) : undefined;
    if (servicio && baseServicio) {
      for (const mo of orden.manoObra) {
        const horas = new Decimal(mo.horas.toString()).toNumber();
        const valorHora = new Decimal(mo.valorHora.toString()).toNumber();
        lineas.push({
          tipo: 'mano_obra',
          productoId: servicio.id,
          sku: servicio.sku,
          nombre: mo.descripcion ? `${servicio.nombre} — ${mo.descripcion}` : servicio.nombre,
          udmId: baseServicio.udmId,
          udm: baseServicio.udm.codigo,
          cantidad: horas,
          precioUnitario: valorHora,
          subtotal: horas * valorHora,
          producto: conUdms(servicio, baseServicio),
        });
      }
    }

    const sinPrecio = lineas.filter((l) => l.tipo === 'repuesto' && l.precioUnitario <= 0);
    const avisos: string[] = [];
    if (!servicio && orden.manoObra.length) {
      avisos.push(
        'No hay un producto de servicio para facturar la mano de obra. Crea uno (por ejemplo SERV-MO “Mano de obra de taller”) marcado como servicio.',
      );
    }
    if (sinPrecio.length) {
      avisos.push(
        `Sin precio de venta: ${sinPrecio.map((l) => l.sku).join(', ')}. Ajusta el precio en la línea antes de cobrar.`,
      );
    }

    return {
      ordenId: orden.id,
      numero: orden.numero,
      estado: orden.estado,
      cliente: orden.tercero,
      facturaId: orden.facturaId,
      cobrable: SERVICIOS_COBRABLES.includes(orden.estado) && !orden.facturaId,
      lineas,
      subtotal: lineas.reduce((a, l) => a + l.subtotal, 0),
      avisos,
    };
  }

  /**
   * Producto con el que se factura la mano de obra. Se prefiere el SKU
   * convencional `SERV-MO`; si la ferretería creó el suyo con otro código, se
   * usa el primer producto marcado como servicio.
   */
  private async productoDeManoObra() {
    const porSku = await this.prisma.producto.findFirst({
      where: { sku: 'SERV-MO', activo: true, esServicio: true },
      select: PRODUCTO_POS,
    });
    if (porSku) return porSku;
    return this.prisma.producto.findFirst({
      where: { esServicio: true, activo: true },
      orderBy: { sku: 'asc' },
      select: PRODUCTO_POS,
    });
  }

  async actualizar(id: string, dto: ActualizarOrdenServicioDto) {
    const orden = await this.prisma.ordenServicio.findUnique({ where: { id } });
    if (!orden) throw new NotFoundException('Orden de servicio no encontrada');

    const data: Prisma.OrdenServicioUpdateInput = {};

    if (dto.estado && dto.estado !== orden.estado) {
      const permitidas = ServiciosService.TRANSICIONES[orden.estado];
      if (!permitidas.includes(dto.estado)) {
        throw new BadRequestException(
          permitidas.length
            ? `Una orden ${orden.estado} solo puede pasar a: ${permitidas.join(', ')}`
            : `Una orden ${orden.estado} ya no admite cambios de estado`,
        );
      }
      // Anular tiene su propio endpoint porque devuelve los repuestos al stock.
      if (dto.estado === EstadoOrdenServicio.ANULADA) {
        throw new BadRequestException('Para anular usa POST /servicios/:id/anular (devuelve los repuestos al inventario)');
      }
      data.estado = dto.estado;
    }

    if (dto.diagnostico !== undefined) data.diagnostico = dto.diagnostico;
    if (dto.equipo !== undefined) data.equipo = dto.equipo;
    if (dto.problemaReportado !== undefined) data.problemaReportado = dto.problemaReportado;
    if (dto.tecnicoId !== undefined) {
      data.tecnico = dto.tecnicoId ? { connect: { id: dto.tecnicoId } } : { disconnect: true };
    }

    await this.prisma.ordenServicio.update({ where: { id }, data });

    // Al entregar el equipo, la serie deja de estar en el taller. Si la garantía
    // sigue abierta se cierra como resuelta: el equipo se devolvió al cliente.
    if (data.estado === EstadoOrdenServicio.ENTREGADA) {
      await this.liberarSerie(id);
    }

    return this.obtener(id);
  }

  /** Devuelve la serie del taller a su estado normal (VENDIDA) y cierra la garantía. */
  private async liberarSerie(ordenId: string) {
    const garantia = await this.prisma.garantiaRma.findUnique({ where: { ordenServicioId: ordenId } });
    if (!garantia?.serieId) return;
    await this.prisma.$transaction([
      this.prisma.serie.update({ where: { id: garantia.serieId }, data: { estado: EstadoSerie.VENDIDA } }),
      this.prisma.garantiaRma.update({
        where: { id: garantia.id },
        data: garantia.estado === EstadoGarantia.ABIERTA || garantia.estado === EstadoGarantia.EN_PROCESO
          ? { estado: EstadoGarantia.RESUELTA }
          : {},
      }),
    ]);
  }

  private async ordenEditable(id: string) {
    const orden = await this.prisma.ordenServicio.findUnique({ where: { id } });
    if (!orden) throw new NotFoundException('Orden de servicio no encontrada');
    if (ServiciosService.FINALIZADOS.includes(orden.estado)) {
      throw new BadRequestException(`La orden está ${orden.estado}; ya no admite cambios`);
    }
    return orden;
  }

  // ─────────────────────────── Repuestos ───────────────────────────

  /**
   * Consume un repuesto del inventario para la reparación.
   * El costo se congela en la línea (igual que en la venta) para que el margen
   * del servicio no cambie después si el costo promedio se mueve.
   */
  async agregarMaterial(ordenId: string, dto: AgregarMaterialDto, usuarioId?: string) {
    await this.ordenEditable(ordenId);

    const udm = await this.prisma.productoUdm.findUnique({
      where: { productoId_udmId: { productoId: dto.productoId, udmId: dto.udmId } },
    });
    if (!udm) throw new BadRequestException('UDM no válida para el producto');

    const cantidadBase = new Decimal(dto.cantidad).abs().times(udm.factor.toString());
    const saldo = await this.prisma.saldoInventario.findUnique({
      where: { productoId_bodegaId: { productoId: dto.productoId, bodegaId: dto.bodegaId } },
    });
    const costoUnitario = new Decimal(saldo?.costoPromedio.toString() ?? 0);

    /*
      Trazabilidad del repuesto. El taller consume del MISMO inventario que el
      mostrador, así que un repuesto con lote o con serie tiene que salir
      diciendo cuál: hasta ahora se descontaba a granel y una batería con lote
      —o un equipo con serie— quedaba consumido sin dejar rastro de cuál se
      usó, que es justo lo que la trazabilidad tiene que responder cuando el
      fabricante llama a revisión.

      Es el gemelo de `VentasService.resolverTrazabilidad`; comparten las
      primitivas de `LotesService` (FEFO, verificación de saldo y validación de
      series) para que la regla sea una sola.
    */
    const producto = await this.prisma.producto.findUnique({
      where: { id: dto.productoId },
      select: { id: true, nombre: true, manejaLote: true, manejaSerie: true },
    });
    if (!producto) throw new NotFoundException('Producto no encontrado');

    let loteId: string | undefined;
    if (dto.loteId && !producto.manejaLote) {
      throw new BadRequestException(`${producto.nombre} no maneja lotes; no se puede indicar uno`);
    }
    if (producto.manejaLote) {
      if (dto.loteId) {
        await this.lotes.verificarSaldoLote(dto.loteId, dto.bodegaId, cantidadBase);
        loteId = dto.loteId;
      } else {
        const disponibles = await this.lotes.lotesDisponibles(producto.id, dto.bodegaId);
        const elegido = disponibles.find((l) =>
          new Decimal(l.disponible).greaterThanOrEqualTo(cantidadBase),
        );
        if (!elegido) {
          throw new ConflictException(
            disponibles.length
              ? `Ningún lote de ${producto.nombre} tiene ${cantidadBase.toString()} en esta bodega; agrégalo en líneas separadas por lote.`
              : `${producto.nombre} maneja lotes y no hay ninguno con saldo en esta bodega.`,
          );
        }
        loteId = elegido.id;
      }
    }

    let serieIds: string[] | undefined;
    if (dto.serieIds?.length && !producto.manejaSerie) {
      throw new BadRequestException(`${producto.nombre} no maneja series; no se pueden indicar`);
    }
    if (producto.manejaSerie) {
      const ids = [...new Set(dto.serieIds ?? [])];
      if (!ids.length) {
        throw new BadRequestException(`${producto.nombre} maneja series: indica cuál se instaló`);
      }
      if (!cantidadBase.equals(ids.length)) {
        throw new BadRequestException(
          `Se consumen ${cantidadBase.toString()} unidades de ${producto.nombre} pero se indicaron ${ids.length} series`,
        );
      }
      await this.lotes.validarSeriesParaVenta(producto.id, dto.bodegaId, ids);
      serieIds = ids;
    }

    await this.prisma.$transaction(async (tx) => {
      // El anti-sobreventa del kardex lanza 409 si no alcanza: un repuesto que
      // no hay en bodega no se puede "usar" en el taller.
      if (serieIds?.length) {
        // Con series va un movimiento por unidad, cada uno con la suya: es la
        // única forma de saber después qué unidad quedó dentro del equipo.
        await this.lotes.marcarVendidas(serieIds, tx);
        for (const serieId of serieIds) {
          await this.kardex.registrar(
            {
              productoId: dto.productoId,
              bodegaId: dto.bodegaId,
              serieId,
              loteId,
              tipo: TipoMovimiento.SALIDA,
              cantidad: new Decimal(1),
              costoUnitario,
              refTipo: 'ORDEN_SERVICIO',
              refId: ordenId,
              nota: 'Repuesto consumido en taller',
              usuarioId,
            },
            tx,
          );
        }
      } else {
        await this.kardex.registrar(
          {
            productoId: dto.productoId,
            bodegaId: dto.bodegaId,
            loteId,
            tipo: TipoMovimiento.SALIDA,
            cantidad: cantidadBase,
            costoUnitario,
            refTipo: 'ORDEN_SERVICIO',
            refId: ordenId,
            nota: 'Repuesto consumido en taller',
            usuarioId,
          },
          tx,
        );
      }
      await tx.ordenServicioMaterial.create({
        data: {
          ordenServicioId: ordenId,
          productoId: dto.productoId,
          cantidad: cantidadBase.toFixed(4),
          costoUnitario: costoUnitario.toFixed(4),
        },
      });
    });

    return this.obtener(ordenId);
  }

  /** Quita un repuesto de la orden y lo devuelve al inventario. */
  async quitarMaterial(ordenId: string, materialId: string, usuarioId?: string) {
    await this.ordenEditable(ordenId);

    const material = await this.prisma.ordenServicioMaterial.findUnique({ where: { id: materialId } });
    if (!material || material.ordenServicioId !== ordenId) {
      throw new NotFoundException('El repuesto no pertenece a esta orden');
    }

    /*
      Se devuelve leyendo los MOVIMIENTOS con los que salió, no la línea.

      La línea solo sabe cuánto; el movimiento sabe de qué bodega, de qué lote
      y con qué serie salió, que es lo que hay que reponer para que la
      trazabilidad siga cuadrando. Es la misma lección de `VentasService.anular`:
      reingresar «lo que dice la línea» le inventa existencias a lo que nunca
      se movió y deja las series vendidas para siempre.

      Con serie hay un movimiento por unidad, así que se toman los más recientes
      hasta completar la cantidad de la línea. ⚠️ Si la orden tuviera DOS líneas
      del mismo producto, cuál corresponde a cuál es ambiguo (la línea no
      apunta a su movimiento); se toman los últimos, que es el comportamiento
      que ya tenía y el que acierta en el caso normal.
    */
    const salidas = await this.prisma.movimientoInventario.findMany({
      where: {
        refTipo: 'ORDEN_SERVICIO',
        refId: ordenId,
        productoId: material.productoId,
        tipo: TipoMovimiento.SALIDA,
      },
      orderBy: { creadoEn: 'desc' },
    });
    if (!salidas.length) throw new BadRequestException('No se encontró el movimiento de salida del repuesto');

    const aDevolver = new Decimal(material.cantidad.toString());
    const usados: typeof salidas = [];
    let acumulado = new Decimal(0);
    for (const mov of salidas) {
      if (acumulado.greaterThanOrEqualTo(aDevolver)) break;
      usados.push(mov);
      // El movimiento guarda el delta CON SIGNO (la salida es negativa).
      acumulado = acumulado.plus(new Decimal(mov.cantidad.toString()).abs());
    }

    const seriesDevueltas = usados.map((m) => m.serieId).filter((x): x is string => !!x);

    await this.prisma.$transaction(async (tx) => {
      for (const mov of usados) {
        await this.kardex.registrar(
          {
            productoId: material.productoId,
            bodegaId: mov.bodegaId,
            loteId: mov.loteId ?? undefined,
            serieId: mov.serieId ?? undefined,
            tipo: TipoMovimiento.AJUSTE_POSITIVO,
            cantidad: new Decimal(mov.cantidad.toString()).abs(),
            costoUnitario: new Decimal(material.costoUnitario.toString()),
            refTipo: 'ORDEN_SERVICIO_DEVOLUCION',
            refId: ordenId,
            nota: 'Repuesto devuelto al inventario',
            usuarioId,
          },
          tx,
        );
      }
      // La unidad vuelve a estar en venta.
      if (seriesDevueltas.length) await this.lotes.marcarDisponibles(seriesDevueltas, tx);
      await tx.ordenServicioMaterial.delete({ where: { id: materialId } });
    });

    return this.obtener(ordenId);
  }

  // ─────────────────────────── Mano de obra ───────────────────────────

  async agregarManoObra(ordenId: string, dto: AgregarManoObraDto) {
    await this.ordenEditable(ordenId);
    await this.prisma.ordenServicioManoObra.create({
      data: {
        ordenServicioId: ordenId,
        descripcion: dto.descripcion,
        horas: new Decimal(dto.horas).toFixed(2),
        valorHora: new Decimal(dto.valorHora).toFixed(2),
      },
    });
    return this.obtener(ordenId);
  }

  async quitarManoObra(ordenId: string, manoObraId: string) {
    await this.ordenEditable(ordenId);
    const linea = await this.prisma.ordenServicioManoObra.findUnique({ where: { id: manoObraId } });
    if (!linea || linea.ordenServicioId !== ordenId) {
      throw new NotFoundException('La mano de obra no pertenece a esta orden');
    }
    await this.prisma.ordenServicioManoObra.delete({ where: { id: manoObraId } });
    return this.obtener(ordenId);
  }

  // ─────────────────────────── Anulación ───────────────────────────

  /**
   * Anula la orden y **devuelve al inventario todos los repuestos consumidos**.
   * Sin esto, anular sería una fuga silenciosa de stock.
   */
  async anular(id: string, dto: AnularOrdenDto, usuarioId?: string) {
    const orden = await this.prisma.ordenServicio.findUnique({
      where: { id },
      include: { materiales: true },
    });
    if (!orden) throw new NotFoundException('Orden de servicio no encontrada');
    if (ServiciosService.FINALIZADOS.includes(orden.estado)) {
      throw new BadRequestException(`La orden está ${orden.estado}; no se puede anular`);
    }

    const movimientos = await this.prisma.movimientoInventario.findMany({
      where: { refTipo: 'ORDEN_SERVICIO', refId: id, tipo: TipoMovimiento.SALIDA },
    });

    await this.prisma.$transaction(async (tx) => {
      for (const material of orden.materiales) {
        const mov = movimientos.find((m) => m.productoId === material.productoId);
        if (!mov) continue;
        await this.kardex.registrar(
          {
            productoId: material.productoId,
            bodegaId: mov.bodegaId,
            tipo: TipoMovimiento.AJUSTE_POSITIVO,
            cantidad: new Decimal(material.cantidad.toString()),
            costoUnitario: new Decimal(material.costoUnitario.toString()),
            refTipo: 'ANULACION_ORDEN_SERVICIO',
            refId: id,
            nota: dto.motivo,
            usuarioId,
          },
          tx,
        );
      }
      await tx.ordenServicioMaterial.deleteMany({ where: { ordenServicioId: id } });
      await tx.ordenServicio.update({
        where: { id },
        data: {
          estado: EstadoOrdenServicio.ANULADA,
          diagnostico: orden.diagnostico ? `${orden.diagnostico}\n[ANULADA] ${dto.motivo}` : `[ANULADA] ${dto.motivo}`,
        },
      });
    });

    await this.liberarSerie(id);
    return this.obtener(id);
  }

  // ─────────────────────────── Garantías / RMA ───────────────────────────

  async listarGarantias(estado?: EstadoGarantia) {
    const garantias = await this.prisma.garantiaRma.findMany({
      where: estado ? { estado } : {},
      include: {
        serie: { select: { id: true, numeroserie: true, estado: true, producto: { select: { sku: true, nombre: true } } } },
        ordenServicio: { select: { id: true, numero: true, estado: true, tercero: { select: { nombre: true } } } },
      },
      orderBy: { creadoEn: 'desc' },
      take: 300,
    });

    return garantias.map((g) => ({
      id: g.id,
      estado: g.estado,
      descripcion: g.descripcion,
      creadoEn: g.creadoEn,
      serie: g.serie && {
        id: g.serie.id,
        numeroSerie: g.serie.numeroserie,
        estado: g.serie.estado,
        producto: g.serie.producto,
      },
      ordenServicio: g.ordenServicio,
    }));
  }

  async crearGarantia(dto: CrearGarantiaDto) {
    if (!dto.serieId && !dto.ordenServicioId) {
      throw new BadRequestException('Indica al menos la serie del equipo o la orden de servicio');
    }
    if (dto.ordenServicioId) {
      const ya = await this.prisma.garantiaRma.findUnique({ where: { ordenServicioId: dto.ordenServicioId } });
      if (ya) throw new BadRequestException('Esa orden de servicio ya tiene una garantía abierta');
    }
    if (dto.serieId) {
      const serie = await this.prisma.serie.findUnique({ where: { id: dto.serieId } });
      if (!serie) throw new NotFoundException('Serie no encontrada');
    }

    const creada = await this.prisma.garantiaRma.create({
      data: {
        serieId: dto.serieId,
        ordenServicioId: dto.ordenServicioId,
        descripcion: dto.descripcion,
        estado: EstadoGarantia.ABIERTA,
      },
    });
    if (dto.serieId) {
      await this.prisma.serie.update({ where: { id: dto.serieId }, data: { estado: EstadoSerie.EN_RMA } });
    }
    return creada;
  }

  async actualizarGarantia(id: string, dto: ActualizarGarantiaDto) {
    const garantia = await this.prisma.garantiaRma.findUnique({ where: { id } });
    if (!garantia) throw new NotFoundException('Garantía no encontrada');

    const actualizada = await this.prisma.garantiaRma.update({
      where: { id },
      data: {
        ...(dto.estado ? { estado: dto.estado } : {}),
        ...(dto.descripcion !== undefined ? { descripcion: dto.descripcion } : {}),
      },
    });

    // Al resolver o rechazar, la unidad sale del limbo de garantía y vuelve a
    // figurar como vendida (está en manos del cliente).
    const cerrada = dto.estado === EstadoGarantia.RESUELTA || dto.estado === EstadoGarantia.RECHAZADA;
    if (cerrada && garantia.serieId) {
      await this.prisma.serie.update({ where: { id: garantia.serieId }, data: { estado: EstadoSerie.VENDIDA } });
    }
    return actualizada;
  }
}
