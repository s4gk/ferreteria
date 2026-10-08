import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EstadoSerie, Prisma, TipoMovimiento } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { KardexService } from './kardex.service';
import { CrearLoteDto, CrearSeriesDto, DarDeBajaSerieDto, EntradaLoteDto } from './dto/lotes.dto';

/**
 * LOTES y SERIES — trazabilidad del inventario.
 *
 * Dos mecanismos distintos, con la misma idea de fondo: saber de QUÉ unidad
 * concreta estamos hablando.
 *   - LOTE: un grupo de unidades que comparten origen y vencimiento (cemento,
 *     selladores, pinturas). Interesa el saldo del lote y cuándo se vence.
 *   - SERIE: UNA unidad identificada (herramienta eléctrica, equipo). Interesa
 *     dónde está, a quién se le vendió y su garantía.
 *
 * Decisión de diseño importante: `saldo_inventario` NO tiene dimensión de lote
 * (es por producto+bodega). El saldo por lote se DERIVA del kardex sumando
 * `movimiento_inventario.cantidad` agrupado por lote — que ya viene con signo.
 * Así no se agrega una segunda proyección que pueda desincronizarse: el kardex
 * append-only sigue siendo la única fuente de verdad.
 */
@Injectable()
export class LotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kardex: KardexService,
  ) {}

  // ──────────────────────────────── LOTES ────────────────────────────────

  /**
   * Saldo de cada lote, por bodega, derivado del kardex.
   * Devuelve un mapa loteId → { total, porBodega[] }.
   */
  private async saldosDeLotes(loteIds: string[]) {
    if (!loteIds.length) return new Map<string, { total: Decimal; porBodega: Map<string, Decimal> }>();

    const filas = await this.prisma.movimientoInventario.groupBy({
      by: ['loteId', 'bodegaId'],
      where: { loteId: { in: loteIds } },
      _sum: { cantidad: true },
    });

    const mapa = new Map<string, { total: Decimal; porBodega: Map<string, Decimal> }>();
    for (const f of filas) {
      if (!f.loteId) continue;
      const cantidad = new Decimal(f._sum.cantidad?.toString() ?? 0);
      const entrada = mapa.get(f.loteId) ?? { total: new Decimal(0), porBodega: new Map() };
      entrada.total = entrada.total.plus(cantidad);
      entrada.porBodega.set(f.bodegaId, cantidad);
      mapa.set(f.loteId, entrada);
    }
    return mapa;
  }

  async listarLotes(filtros: {
    productoId?: string;
    bodegaId?: string;
    q?: string;
    soloConSaldo?: boolean;
  }) {
    const where: Prisma.LoteWhereInput = {};
    if (filtros.productoId) where.productoId = filtros.productoId;
    if (filtros.q) {
      where.OR = [
        { codigo: { contains: filtros.q, mode: 'insensitive' } },
        { producto: { nombre: { contains: filtros.q, mode: 'insensitive' } } },
        { producto: { sku: { contains: filtros.q, mode: 'insensitive' } } },
      ];
    }

    const lotes = await this.prisma.lote.findMany({
      where,
      include: { producto: { select: { id: true, sku: true, nombre: true } } },
      orderBy: [{ fechaVencimiento: 'asc' }, { creadoEn: 'desc' }],
      take: 500,
    });

    const saldos = await this.saldosDeLotes(lotes.map((l) => l.id));
    const bodegas = await this.prisma.bodega.findMany({ select: { id: true, codigo: true, nombre: true } });
    const nombreBodega = new Map(bodegas.map((b) => [b.id, b]));

    return lotes
      .map((l) => {
        const saldo = saldos.get(l.id);
        const porBodega = [...(saldo?.porBodega ?? new Map())]
          .filter(([, cant]) => !cant.isZero())
          .map(([bodegaId, cant]) => ({
            bodegaId,
            bodega: nombreBodega.get(bodegaId)?.nombre ?? '—',
            codigoBodega: nombreBodega.get(bodegaId)?.codigo ?? '',
            cantidad: cant.toNumber(),
          }));
        return {
          id: l.id,
          codigo: l.codigo,
          producto: l.producto,
          fechaVencimiento: l.fechaVencimiento,
          diasParaVencer: this.diasParaVencer(l.fechaVencimiento),
          estadoVencimiento: this.estadoVencimiento(l.fechaVencimiento),
          saldoTotal: (saldo?.total ?? new Decimal(0)).toNumber(),
          porBodega,
          creadoEn: l.creadoEn,
        };
      })
      .filter((l) => {
        if (filtros.soloConSaldo && l.saldoTotal <= 0) return false;
        if (filtros.bodegaId && !l.porBodega.some((b) => b.bodegaId === filtros.bodegaId)) return false;
        return true;
      });
  }

  private diasParaVencer(fecha: Date | null): number | null {
    if (!fecha) return null;
    const hoy = new Date();
    // Comparación por día calendario: si vence hoy son 0 días, no unas horas.
    const truncar = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return Math.round((truncar(fecha) - truncar(hoy)) / 86_400_000);
  }

  private estadoVencimiento(fecha: Date | null): 'sin_fecha' | 'vencido' | 'por_vencer' | 'vigente' {
    const dias = this.diasParaVencer(fecha);
    if (dias === null) return 'sin_fecha';
    if (dias < 0) return 'vencido';
    if (dias <= 30) return 'por_vencer';
    return 'vigente';
  }

  async crearLote(dto: CrearLoteDto) {
    const producto = await this.prisma.producto.findUnique({ where: { id: dto.productoId } });
    if (!producto) throw new NotFoundException('Producto no encontrado');
    if (!producto.manejaLote) {
      throw new BadRequestException(
        `"${producto.nombre}" no maneja lotes. Actívalo en el editor del producto antes de crear lotes.`,
      );
    }

    const codigo = dto.codigo.trim();
    if (!codigo) throw new BadRequestException('El código del lote es obligatorio');

    const duplicado = await this.prisma.lote.findUnique({
      where: { productoId_codigo: { productoId: dto.productoId, codigo } },
    });
    if (duplicado) throw new BadRequestException(`El lote "${codigo}" ya existe para este producto`);

    return this.prisma.lote.create({
      data: {
        productoId: dto.productoId,
        codigo,
        fechaVencimiento: dto.fechaVencimiento ? new Date(dto.fechaVencimiento) : null,
      },
      include: { producto: { select: { sku: true, nombre: true } } },
    });
  }

  /** Entrada de stock a un lote concreto (compra, producción, carga inicial). */
  async entradaLote(loteId: string, dto: EntradaLoteDto, usuarioId?: string) {
    const lote = await this.prisma.lote.findUnique({
      where: { id: loteId },
      include: { producto: { select: { id: true, nombre: true } } },
    });
    if (!lote) throw new NotFoundException('Lote no encontrado');

    const udm = await this.prisma.productoUdm.findUnique({
      where: { productoId_udmId: { productoId: lote.productoId, udmId: dto.udmId } },
    });
    if (!udm) throw new BadRequestException('UDM no válida para el producto');

    const cantidadBase = new Decimal(dto.cantidad).abs().times(udm.factor.toString());

    await this.kardex.registrar({
      productoId: lote.productoId,
      bodegaId: dto.bodegaId,
      loteId: lote.id,
      tipo: TipoMovimiento.ENTRADA,
      cantidad: cantidadBase,
      costoUnitario: dto.costoUnitario,
      refTipo: 'LOTE',
      refId: lote.id,
      nota: dto.motivo ?? `Entrada al lote ${lote.codigo}`,
      usuarioId,
    });

    return this.detalleLote(lote.id);
  }

  async detalleLote(id: string) {
    const lote = await this.prisma.lote.findUnique({
      where: { id },
      include: { producto: { select: { id: true, sku: true, nombre: true } } },
    });
    if (!lote) throw new NotFoundException('Lote no encontrado');

    const movimientos = await this.prisma.movimientoInventario.findMany({
      where: { loteId: id },
      include: { bodega: { select: { codigo: true, nombre: true } } },
      orderBy: { creadoEn: 'desc' },
      take: 200,
    });

    const saldos = await this.saldosDeLotes([id]);
    const saldo = saldos.get(id);
    const bodegas = await this.prisma.bodega.findMany({ select: { id: true, codigo: true, nombre: true } });
    const nombreBodega = new Map(bodegas.map((b) => [b.id, b]));

    return {
      id: lote.id,
      codigo: lote.codigo,
      producto: lote.producto,
      fechaVencimiento: lote.fechaVencimiento,
      diasParaVencer: this.diasParaVencer(lote.fechaVencimiento),
      estadoVencimiento: this.estadoVencimiento(lote.fechaVencimiento),
      saldoTotal: (saldo?.total ?? new Decimal(0)).toNumber(),
      porBodega: [...(saldo?.porBodega ?? new Map())]
        .filter(([, c]) => !c.isZero())
        .map(([bodegaId, c]) => ({
          bodegaId,
          bodega: nombreBodega.get(bodegaId)?.nombre ?? '—',
          cantidad: c.toNumber(),
        })),
      movimientos: movimientos.map((m) => ({
        id: m.id,
        fecha: m.creadoEn,
        tipo: m.tipo,
        bodega: m.bodega.nombre,
        cantidad: new Decimal(m.cantidad.toString()).toNumber(),
        nota: m.nota,
      })),
    };
  }

  /**
   * Lotes vencidos o próximos a vencer que TODAVÍA tienen saldo.
   * Un lote vencido sin existencias ya no es un problema, así que no se reporta.
   */
  async alertasVencimiento(dias = 30) {
    const limite = new Date();
    limite.setDate(limite.getDate() + dias);

    const lotes = await this.prisma.lote.findMany({
      where: { fechaVencimiento: { not: null, lte: limite } },
      include: { producto: { select: { id: true, sku: true, nombre: true } } },
      orderBy: { fechaVencimiento: 'asc' },
    });

    const saldos = await this.saldosDeLotes(lotes.map((l) => l.id));
    const conSaldo = lotes
      .map((l) => ({
        id: l.id,
        codigo: l.codigo,
        producto: l.producto,
        fechaVencimiento: l.fechaVencimiento,
        diasParaVencer: this.diasParaVencer(l.fechaVencimiento),
        estadoVencimiento: this.estadoVencimiento(l.fechaVencimiento),
        saldoTotal: (saldos.get(l.id)?.total ?? new Decimal(0)).toNumber(),
      }))
      .filter((l) => l.saldoTotal > 0);

    return {
      dias,
      vencidos: conSaldo.filter((l) => l.estadoVencimiento === 'vencido'),
      porVencer: conSaldo.filter((l) => l.estadoVencimiento !== 'vencido'),
    };
  }

  /**
   * Lotes con saldo en una bodega, ordenados FEFO (primero el que vence antes).
   * Es lo que el POS necesita para sugerir de cuál despachar.
   */
  async lotesDisponibles(productoId: string, bodegaId: string) {
    const lotes = await this.prisma.lote.findMany({
      where: { productoId },
      orderBy: [{ fechaVencimiento: 'asc' }],
    });
    const saldos = await this.saldosDeLotes(lotes.map((l) => l.id));

    return lotes
      .map((l) => ({
        id: l.id,
        codigo: l.codigo,
        fechaVencimiento: l.fechaVencimiento,
        diasParaVencer: this.diasParaVencer(l.fechaVencimiento),
        estadoVencimiento: this.estadoVencimiento(l.fechaVencimiento),
        disponible: (saldos.get(l.id)?.porBodega.get(bodegaId) ?? new Decimal(0)).toNumber(),
      }))
      .filter((l) => l.disponible > 0)
      // FEFO: los que tienen fecha primero (y entre ellos, el más próximo);
      // los que no tienen fecha van al final.
      .sort((a, b) => {
        if (!a.fechaVencimiento && !b.fechaVencimiento) return 0;
        if (!a.fechaVencimiento) return 1;
        if (!b.fechaVencimiento) return -1;
        return a.fechaVencimiento.getTime() - b.fechaVencimiento.getTime();
      });
  }

  /**
   * Valida que un lote pueda despachar `cantidadBase` desde una bodega.
   * El anti-sobreventa del kardex protege el saldo del PRODUCTO, pero no sabe
   * de lotes: sin esta comprobación se podría sacar de un lote que ya se agotó
   * mientras el producto sí tiene stock en otro lote.
   */
  async verificarSaldoLote(loteId: string, bodegaId: string, cantidadBase: Decimal) {
    const lote = await this.prisma.lote.findUnique({ where: { id: loteId } });
    if (!lote) throw new NotFoundException('Lote no encontrado');

    const saldos = await this.saldosDeLotes([loteId]);
    const disponible = saldos.get(loteId)?.porBodega.get(bodegaId) ?? new Decimal(0);
    if (disponible.lessThan(cantidadBase)) {
      throw new ConflictException(
        `El lote ${lote.codigo} solo tiene ${disponible.toString()} en esta bodega y se piden ${cantidadBase.toString()}`,
      );
    }
    return lote;
  }

  // ──────────────────────────────── SERIES ───────────────────────────────

  async listarSeries(filtros: { productoId?: string; estado?: EstadoSerie; q?: string }) {
    const where: Prisma.SerieWhereInput = {};
    if (filtros.productoId) where.productoId = filtros.productoId;
    if (filtros.estado) where.estado = filtros.estado;
    if (filtros.q) {
      where.OR = [
        { numeroserie: { contains: filtros.q, mode: 'insensitive' } },
        { producto: { nombre: { contains: filtros.q, mode: 'insensitive' } } },
        { producto: { sku: { contains: filtros.q, mode: 'insensitive' } } },
      ];
    }

    const series = await this.prisma.serie.findMany({
      where,
      include: { producto: { select: { id: true, sku: true, nombre: true } } },
      orderBy: { creadoEn: 'desc' },
      take: 500,
    });

    return series.map((s) => ({
      id: s.id,
      numeroSerie: s.numeroserie,
      estado: s.estado,
      producto: s.producto,
      creadoEn: s.creadoEn,
    }));
  }

  /**
   * Alta de series CON su entrada de stock.
   *
   * Van juntas a propósito: una serie es una unidad física, así que registrar
   * la serie sin mover el kardex dejaría el conteo de series disponibles y el
   * saldo del producto contando cosas distintas.
   */
  async crearSeries(dto: CrearSeriesDto, usuarioId?: string) {
    const producto = await this.prisma.producto.findUnique({ where: { id: dto.productoId } });
    if (!producto) throw new NotFoundException('Producto no encontrado');
    if (!producto.manejaSerie) {
      throw new BadRequestException(
        `"${producto.nombre}" no maneja series. Actívalo en el editor del producto antes de registrarlas.`,
      );
    }

    const numeros = [...new Set(dto.numeros.map((n) => n.trim()).filter(Boolean))];
    if (!numeros.length) throw new BadRequestException('No se recibió ningún número de serie válido');
    if (numeros.length !== dto.numeros.length) {
      throw new BadRequestException('Hay números de serie repetidos o vacíos en la lista');
    }

    const existentes = await this.prisma.serie.findMany({
      where: { productoId: dto.productoId, numeroserie: { in: numeros } },
      select: { numeroserie: true },
    });
    if (existentes.length) {
      throw new BadRequestException(
        `Estas series ya estaban registradas: ${existentes.map((e) => e.numeroserie).join(', ')}`,
      );
    }

    const udmBase = await this.prisma.productoUdm.findFirst({
      where: { productoId: dto.productoId, esBase: true },
    });
    if (!udmBase) throw new BadRequestException('El producto no tiene UDM base configurada');

    return this.prisma.$transaction(async (tx) => {
      const creadas = [];
      for (const numero of numeros) {
        const serie = await tx.serie.create({
          data: { productoId: dto.productoId, numeroserie: numero, estado: EstadoSerie.DISPONIBLE },
        });
        // Una unidad por serie, en UDM base.
        await this.kardex.registrar(
          {
            productoId: dto.productoId,
            bodegaId: dto.bodegaId,
            serieId: serie.id,
            tipo: TipoMovimiento.ENTRADA,
            cantidad: 1,
            costoUnitario: dto.costoUnitario,
            refTipo: 'SERIE',
            refId: serie.id,
            nota: dto.motivo ?? `Alta de serie ${numero}`,
            usuarioId,
          },
          tx,
        );
        creadas.push({ id: serie.id, numeroSerie: serie.numeroserie, estado: serie.estado });
      }
      return { creadas, cantidad: creadas.length };
    });
  }

  /**
   * Trazabilidad de una serie: dónde está, por dónde pasó, a quién se vendió
   * y qué garantías tiene. Es la consulta que se hace en el mostrador cuando
   * llega un cliente con un equipo dañado.
   */
  async detalleSerie(idONumero: string) {
    const serie = await this.prisma.serie.findFirst({
      where: { OR: [{ id: idONumero }, { numeroserie: idONumero }] },
      include: {
        producto: { select: { id: true, sku: true, nombre: true } },
        garantias: { orderBy: { creadoEn: 'desc' } },
      },
    });
    if (!serie) throw new NotFoundException('Serie no encontrada');

    const movimientos = await this.prisma.movimientoInventario.findMany({
      where: { serieId: serie.id },
      include: { bodega: { select: { codigo: true, nombre: true } } },
      orderBy: { creadoEn: 'desc' },
    });

    // La venta se rastrea por el movimiento de salida: refTipo/refId apuntan a
    // la factura, así se sabe a quién se le entregó esta unidad.
    const salida = movimientos.find((m) => m.refTipo === 'FACTURA' && m.refId);
    const venta = salida?.refId
      ? await this.prisma.factura.findUnique({
          where: { id: salida.refId },
          select: {
            id: true,
            creadoEn: true,
            adquirenteNombre: true,
            tercero: { select: { nombre: true, documento: true, telefono: true } },
            documentoFiscal: { select: { prefijo: true, numero: true } },
          },
        })
      : null;

    return {
      id: serie.id,
      numeroSerie: serie.numeroserie,
      estado: serie.estado,
      producto: serie.producto,
      creadoEn: serie.creadoEn,
      venta: venta && {
        facturaId: venta.id,
        fecha: venta.creadoEn,
        numeroFiscal: venta.documentoFiscal
          ? `${venta.documentoFiscal.prefijo}-${venta.documentoFiscal.numero}`
          : null,
        cliente: venta.tercero?.nombre ?? venta.adquirenteNombre ?? 'Consumidor final',
        documento: venta.tercero?.documento ?? null,
        telefono: venta.tercero?.telefono ?? null,
      },
      garantias: serie.garantias,
      movimientos: movimientos.map((m) => ({
        id: m.id,
        fecha: m.creadoEn,
        tipo: m.tipo,
        bodega: m.bodega.nombre,
        cantidad: new Decimal(m.cantidad.toString()).toNumber(),
        nota: m.nota,
      })),
    };
  }

  /** Baja de una serie (daño, pérdida): sale del stock y queda marcada. */
  async darDeBaja(serieId: string, dto: DarDeBajaSerieDto, usuarioId?: string) {
    const serie = await this.prisma.serie.findUnique({ where: { id: serieId } });
    if (!serie) throw new NotFoundException('Serie no encontrada');
    if (serie.estado !== EstadoSerie.DISPONIBLE) {
      throw new BadRequestException(`La serie está ${serie.estado}; solo se puede dar de baja una DISPONIBLE`);
    }

    // Si no dicen la bodega, se usa aquella donde el kardex dice que está.
    const bodegaId = dto.bodegaId ?? (await this.bodegaDeLaSerie(serie.id));
    if (!bodegaId) throw new BadRequestException('No se pudo determinar en qué bodega está la serie');

    return this.prisma.$transaction(async (tx) => {
      await this.kardex.registrar(
        {
          productoId: serie.productoId,
          bodegaId,
          serieId: serie.id,
          tipo: TipoMovimiento.AJUSTE_NEGATIVO,
          cantidad: 1,
          refTipo: 'BAJA_SERIE',
          refId: serie.id,
          nota: dto.motivo,
          usuarioId,
        },
        tx,
      );
      return tx.serie.update({ where: { id: serie.id }, data: { estado: EstadoSerie.DADA_DE_BAJA } });
    });
  }

  /** Bodega donde la serie tiene saldo positivo según el kardex. */
  async bodegaDeLaSerie(serieId: string): Promise<string | null> {
    const filas = await this.prisma.movimientoInventario.groupBy({
      by: ['bodegaId'],
      where: { serieId },
      _sum: { cantidad: true },
    });
    const conSaldo = filas.find((f) => new Decimal(f._sum.cantidad?.toString() ?? 0).greaterThan(0));
    return conSaldo?.bodegaId ?? null;
  }

  /**
   * Validación de solo lectura de las series que se van a vender: que existan,
   * que sean del producto de la línea, que estén disponibles y que estén en la
   * bodega desde la que se despacha.
   *
   * Se corre ANTES de abrir la transacción de la venta para fallar barato; la
   * comprobación autoritativa (contra carreras entre dos cajas) la hace
   * `marcarVendidas` dentro de la transacción.
   */
  async validarSeriesParaVenta(productoId: string, bodegaId: string, serieIds: string[]) {
    const series = await this.prisma.serie.findMany({ where: { id: { in: serieIds } } });
    if (series.length !== serieIds.length) {
      throw new BadRequestException('Alguna de las series indicadas no existe');
    }

    const ajenas = series.filter((s) => s.productoId !== productoId);
    if (ajenas.length) {
      throw new BadRequestException(
        `Estas series son de otro producto: ${ajenas.map((s) => s.numeroserie).join(', ')}`,
      );
    }

    const noDisponibles = series.filter((s) => s.estado !== EstadoSerie.DISPONIBLE);
    if (noDisponibles.length) {
      throw new ConflictException(
        `Estas series ya no están disponibles: ${noDisponibles.map((s) => `${s.numeroserie} (${s.estado})`).join(', ')}`,
      );
    }

    for (const s of series) {
      const bodega = await this.bodegaDeLaSerie(s.id);
      if (bodega !== bodegaId) {
        throw new ConflictException(`La serie ${s.numeroserie} no está en la bodega desde la que se vende`);
      }
    }

    return series;
  }

  /**
   * Marca series como vendidas y valida que estén disponibles.
   * Lo usa la venta; se hace dentro de su transacción.
   */
  async marcarVendidas(serieIds: string[], tx: Prisma.TransactionClient) {
    const series = await tx.serie.findMany({ where: { id: { in: serieIds } } });
    if (series.length !== serieIds.length) {
      throw new BadRequestException('Alguna de las series indicadas no existe');
    }
    const noDisponibles = series.filter((s) => s.estado !== EstadoSerie.DISPONIBLE);
    if (noDisponibles.length) {
      throw new ConflictException(
        `Estas series ya no están disponibles: ${noDisponibles.map((s) => `${s.numeroserie} (${s.estado})`).join(', ')}`,
      );
    }
    await tx.serie.updateMany({ where: { id: { in: serieIds } }, data: { estado: EstadoSerie.VENDIDA } });
    return series;
  }

  /**
   * Series que el cliente trae de vuelta en una devolución.
   *
   * No basta con que la serie exista: tiene que ser del producto de la línea,
   * estar VENDIDA y que su **última salida haya sido esa misma factura**. Ese
   * último punto es el que impide devolver contra la factura equivocada una
   * unidad que ya se revendió, y también que la misma serie se devuelva dos
   * veces (tras la primera devolución vuelve a DISPONIBLE y deja de estar
   * vendida).
   *
   * Devuelve, por serie, la bodega y el lote por los que salió, para reingresar
   * exactamente donde estaba.
   */
  async validarSeriesParaDevolucion(productoId: string, facturaId: string, serieIds: string[]) {
    const series = await this.prisma.serie.findMany({ where: { id: { in: serieIds } } });
    if (series.length !== serieIds.length) {
      throw new BadRequestException('Alguna de las series indicadas no existe');
    }

    const ajenas = series.filter((s) => s.productoId !== productoId);
    if (ajenas.length) {
      throw new BadRequestException(
        `Estas series son de otro producto: ${ajenas.map((s) => s.numeroserie).join(', ')}`,
      );
    }

    // Una unidad que está en el taller (EN_GARANTIA/EN_RMA) o dada de baja no
    // puede volver a la estantería como si nada.
    const noVendidas = series.filter((s) => s.estado !== EstadoSerie.VENDIDA);
    if (noVendidas.length) {
      throw new BadRequestException(
        `Estas series no están en poder del cliente: ${noVendidas
          .map((s) => `${s.numeroserie} (${s.estado})`)
          .join(', ')}`,
      );
    }

    const origen = new Map<string, { bodegaId: string; loteId: string | null }>();
    for (const s of series) {
      const ultimaVenta = await this.prisma.movimientoInventario.findFirst({
        where: { serieId: s.id, refTipo: 'FACTURA' },
        orderBy: { creadoEn: 'desc' },
        select: { refId: true, bodegaId: true, loteId: true },
      });
      if (!ultimaVenta || ultimaVenta.refId !== facturaId) {
        throw new BadRequestException(`La serie ${s.numeroserie} no se vendió en esta factura`);
      }
      origen.set(s.id, { bodegaId: ultimaVenta.bodegaId, loteId: ultimaVenta.loteId });
    }

    return { series, origen };
  }

  /** Devuelve series al stock disponible (devolución de venta). */
  async marcarDisponibles(serieIds: string[], tx: Prisma.TransactionClient) {
    if (!serieIds.length) return;
    await tx.serie.updateMany({
      where: { id: { in: serieIds } },
      data: { estado: EstadoSerie.DISPONIBLE },
    });
  }
}
