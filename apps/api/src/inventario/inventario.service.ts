import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CausalMerma, ClasificacionIva, Prisma, TipoMovimiento } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { ImagenesService } from '../common/storage/imagenes.service';
import { KardexService } from './kardex.service';
import {
  ActualizarProductoDto,
  AgregarUdmDto,
  AjusteDto,
  CrearBodegaDto,
  CrearCategoriaDto,
  CrearMermaDto,
  CrearProductoDto,
  CrearTomaDto,
  CrearUdmDto,
  AjusteMasivoPreciosDto,
  ImportarProductosDto,
  TrasladoDto,
} from './dto/inventario.dto';

@Injectable()
export class InventarioService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kardex: KardexService,
    private readonly imagenes: ImagenesService,
  ) {}

  /**
   * Cambia la foto de un producto. La anterior se borra del disco: sin esto
   * cada reemplazo dejaría un archivo huérfano que nadie volvería a mirar.
   */
  async guardarImagen(productoId: string, archivo: { originalname?: string; mimetype?: string; size?: number; buffer: Buffer }) {
    const producto = await this.prisma.producto.findUnique({
      where: { id: productoId },
      select: { id: true, imagenArchivo: true },
    });
    if (!producto) throw new NotFoundException('Producto no encontrado');

    const nombre = await this.imagenes.guardar(archivo);
    await this.prisma.producto.update({ where: { id: productoId }, data: { imagenArchivo: nombre } });
    await this.imagenes.borrar(producto.imagenArchivo);
    return { ok: true };
  }

  /** Bytes de la foto para servirla. */
  async leerImagen(productoId: string) {
    const producto = await this.prisma.producto.findUnique({
      where: { id: productoId },
      select: { imagenArchivo: true },
    });
    if (!producto?.imagenArchivo) throw new NotFoundException('Ese producto no tiene foto');
    return this.imagenes.leer(producto.imagenArchivo);
  }

  async quitarImagen(productoId: string) {
    const producto = await this.prisma.producto.findUnique({
      where: { id: productoId },
      select: { id: true, imagenArchivo: true },
    });
    if (!producto) throw new NotFoundException('Producto no encontrado');
    await this.prisma.producto.update({ where: { id: productoId }, data: { imagenArchivo: null } });
    await this.imagenes.borrar(producto.imagenArchivo);
    return { ok: true };
  }

  /**
   * Búsqueda predictiva para el POS (objetivo <250ms; índices en nombre/código).
   *
   * Sugiere desde la primera letra y **por palabras sueltas**: cada palabra
   * tiene que aparecer en algún campo, así que "mart 16" encuentra "Martillo
   * carpintero 16 oz" sin escribir el nombre corrido.
   *
   * El orden es por relevancia. Con `contains` a secas el orden lo decidía
   * Postgres: al teclear "ce" el cajero podía ver primero "Guantes de carnaza"
   * —que contiene "ce" a mitad de palabra— y el "Cemento" obvio quedaba
   * enterrado. Ahora manda el código exacto (lo que deja un escáner), luego lo
   * que EMPIEZA por el término y por último lo que solo lo contiene.
   *
   * Con `bodegaId` cada producto viene con su `stock` en esa sede, para que el
   * POS avise del faltante al agregar y no al cobrar.
   */
  async buscarProductos(q: string, limit = 20, verCosto = true, bodegaId?: string) {
    const termino = q.trim();
    if (!termino) return [];
    const palabras = termino.split(/\s+/).filter(Boolean).slice(0, 6);

    const productos = await this.prisma.producto.findMany({
      where: {
        activo: true,
        // AND entre palabras, OR entre campos.
        AND: palabras.map((p) => ({
          OR: [
            { nombre: { contains: p, mode: 'insensitive' as const } },
            { sku: { contains: p, mode: 'insensitive' as const } },
            { codigoBarras: { contains: p, mode: 'insensitive' as const } },
          ],
        })),
      },
      // Se pide de más para poder ordenar por relevancia y recortar después:
      // si se cortara en `limit` antes de ordenar, el resultado bueno podría
      // quedar fuera del corte.
      take: Math.min(limit * 5, 100),
      include: { udms: { include: { udm: true } }, categoria: true },
    });

    const elegidos = productos
      .map((p) => ({ p, r: this.relevancia(p, termino) }))
      .sort((a, b) => a.r - b.r || a.p.nombre.localeCompare(b.p.nombre, 'es'))
      .slice(0, limit)
      .map((x) => x.p);

    const visibles = verCosto ? elegidos : elegidos.map((p) => this.omitCosto(p));

    // Sin bodega concreta se devuelve el saldo SUMADO de todas las bodegas: es
    // lo que necesita quien toma un encargo («¿esto hay que conseguirlo o ya lo
    // tenemos en alguna sede?»), a diferencia del POS, que solo puede despachar
    // de la suya y por eso sí manda `bodegaId`.
    if (!bodegaId) {
      const totales = await this.prisma.saldoInventario.groupBy({
        by: ['productoId'],
        where: { productoId: { in: elegidos.map((p) => p.id) } },
        _sum: { cantidad: true },
      });
      const porProductoTotal = new Map(
        totales.map((t) => [t.productoId, t._sum.cantidad?.toString() ?? '0']),
      );
      return visibles.map((p) => ({ ...p, stockTotal: porProductoTotal.get(p.id) ?? '0' }));
    }

    const stock = await this.stockDe(
      bodegaId,
      elegidos.map((p) => p.id),
    );
    const porProducto = new Map(stock.map((s) => [s.productoId, s.cantidad]));
    return visibles.map((p) => ({ ...p, stock: porProducto.get(p.id) ?? '0' }));
  }

  /** Menor = mejor coincidencia. Ver `buscarProductos`. */
  private relevancia(
    p: { nombre: string; sku: string; codigoBarras: string | null },
    termino: string,
  ): number {
    const t = termino.toLowerCase();
    const nombre = p.nombre.toLowerCase();
    const sku = p.sku.toLowerCase();
    const codigo = (p.codigoBarras ?? '').toLowerCase();
    if (sku === t || codigo === t) return 0;
    if (sku.startsWith(t) || codigo.startsWith(t)) return 1;
    if (nombre.startsWith(t)) return 2;
    // Empieza alguna palabra del nombre ("perc" → "Taladro percutor").
    if (nombre.split(/[\s/(),.-]+/).some((w) => w.startsWith(t))) return 3;
    return 4;
  }

  /**
   * Saldo de unos productos en una bodega, en UDM base. Lo consume el carrito
   * del POS: es lo mismo que `existencias` pero sin arrastrar el producto
   * entero por cada fila, porque el POS lo consulta a cada cambio del carrito.
   */
  async stockDe(bodegaId: string, productoIds: string[]) {
    if (productoIds.length === 0) return [];
    const saldos = await this.prisma.saldoInventario.findMany({
      where: { bodegaId, productoId: { in: productoIds } },
      select: { productoId: true, cantidad: true },
    });
    const out = saldos.map((s) => ({ productoId: s.productoId, cantidad: s.cantidad.toString() }));

    // Un kit no tiene saldo propio (nunca entra al kardex), así que sin esto el
    // POS lo pintaría «Sin stock» en rojo y dejaría el botón Cobrar apagado
    // sobre algo perfectamente vendible. Su existencia es cuántos se pueden
    // armar con las piezas que hay.
    const kits = await this.armablesDeKit(bodegaId, productoIds);
    if (!kits.size) return out;
    return [
      ...out.filter((s) => !kits.has(s.productoId)),
      ...[...kits].map(([productoId, cantidad]) => ({ productoId, cantidad })),
    ];
  }

  /**
   * Cuántas unidades de cada kit se pueden armar en una bodega: el mínimo, entre
   * sus piezas, de `existencia ÷ cantidad que pide el kit`, redondeado hacia
   * abajo (medio kit no se vende).
   *
   * Las piezas de servicio no limitan: la instalación no se agota. Un kit sin
   * componentes da 0 — coincide con que la venta lo rechaza.
   */
  private async armablesDeKit(
    bodegaId: string,
    productoIds: string[],
  ): Promise<Map<string, string>> {
    const kits = await this.prisma.producto.findMany({
      where: { id: { in: productoIds }, esKit: true },
      select: {
        id: true,
        kitComponentes: {
          select: {
            cantidad: true,
            productoComponente: { select: { id: true, esServicio: true } },
          },
        },
      },
    });
    const resultado = new Map<string, string>();
    if (!kits.length) return resultado;

    // Una sola consulta para las piezas de todos los kits de la tanda: el POS
    // llama a esto a cada cambio del carrito.
    const piezaIds = [
      ...new Set(
        kits.flatMap((k) =>
          k.kitComponentes
            .filter((c) => !c.productoComponente.esServicio)
            .map((c) => c.productoComponente.id),
        ),
      ),
    ];
    const saldosPiezas = await this.prisma.saldoInventario.findMany({
      where: { bodegaId, productoId: { in: piezaIds } },
      select: { productoId: true, cantidad: true },
    });
    const saldoDe = new Map(saldosPiezas.map((s) => [s.productoId, new Decimal(s.cantidad.toString())]));

    for (const kit of kits) {
      const exigencias = kit.kitComponentes.filter((c) => !c.productoComponente.esServicio);
      if (!exigencias.length) {
        resultado.set(kit.id, '0');
        continue;
      }
      let armables: Decimal | null = null;
      for (const c of exigencias) {
        const porKit = new Decimal(c.cantidad.toString());
        if (porKit.lessThanOrEqualTo(0)) continue;
        const hay = saldoDe.get(c.productoComponente.id) ?? new Decimal(0);
        const cabe = hay.div(porKit).floor();
        armables = armables === null ? cabe : Decimal.min(armables, cabe);
      }
      resultado.set(kit.id, (armables ?? new Decimal(0)).toString());
    }
    return resultado;
  }

  /**
   * Resuelve el precio de venta de cada ítem según la lista del cliente.
   * Regla (única fuente de verdad de precios del POS): precio de la lista del
   * cliente → precio de la lista por defecto → precio base del producto
   * (`precioVenta`, por UDM base) escalado por el factor de la UDM elegida.
   */
  async resolverPrecios(
    listaId: string | null,
    items: { productoId: string; udmId: string }[],
  ): Promise<{ productoId: string; udmId: string; precio: string }[]> {
    const productoIds = [...new Set(items.map((i) => i.productoId))];
    const [productos, listaDefault] = await Promise.all([
      this.prisma.producto.findMany({
        where: { id: { in: productoIds } },
        select: {
          id: true,
          precioVenta: true,
          udms: { select: { udmId: true, factor: true } },
          precios: { select: { listaId: true, udmId: true, precio: true } },
        },
      }),
      this.prisma.listaPrecio.findFirst({ where: { esDefault: true }, select: { id: true } }),
    ]);
    const defId = listaDefault?.id ?? null;
    const byId = new Map(productos.map((p) => [p.id, p]));

    return items.map((it) => {
      const p = byId.get(it.productoId);
      let precio = '0.00';
      if (p) {
        const pick = (lid: string | null) =>
          lid ? p.precios.find((x) => x.listaId === lid && x.udmId === it.udmId) : undefined;
        const encontrado = pick(listaId) ?? pick(defId);
        if (encontrado) {
          precio = new Decimal(encontrado.precio.toString()).toFixed(2);
        } else {
          const factor = p.udms.find((u) => u.udmId === it.udmId)?.factor;
          precio = new Decimal(p.precioVenta.toString())
            .times(factor ? factor.toString() : 1)
            .toFixed(2);
        }
      }
      return { productoId: it.productoId, udmId: it.udmId, precio };
    });
  }

  /** Quita el costo promedio de un producto (RBAC: sin `inventario.costo.leer`). */
  private omitCosto<T extends { costoPromedio?: unknown }>(p: T): Omit<T, 'costoPromedio'> {
    const { costoPromedio: _c, ...rest } = p as Record<string, unknown>;
    return rest as Omit<T, 'costoPromedio'>;
  }

  /** Bodegas activas (principal primero). */
  async listarBodegas() {
    return this.prisma.bodega.findMany({
      where: { activa: true },
      orderBy: [{ esPrincipal: 'desc' }, { nombre: 'asc' }],
    });
  }

  /** Saldos por producto/bodega (caché derivado del kardex). */
  async existencias(bodegaId?: string, verCosto = true) {
    const saldos = await this.prisma.saldoInventario.findMany({
      where: bodegaId ? { bodegaId } : undefined,
      include: {
        producto: { include: { udms: { include: { udm: true } }, categoria: true } },
        bodega: true,
      },
      orderBy: { producto: { nombre: 'asc' } },
    });
    if (verCosto) return saldos;
    return saldos.map((s) => {
      const { costoPromedio: _c, producto, ...rest } = s;
      return { ...rest, producto: this.omitCosto(producto) };
    });
  }

  async listarUdms() {
    return this.prisma.unidadMedida.findMany({ orderBy: { codigo: 'asc' } });
  }

  /**
   * Categorías del catálogo.
   *
   * `soloConActivos` es para el MOSTRADOR: devuelve únicamente las que tienen
   * algo que vender y las ordena por cuántos productos activos cuelgan de ellas.
   * Dos razones, las dos aprendidas del sistema en marcha:
   *
   *  - Una categoría vacía es un callejón sin salida: el cajero la toca y la
   *    rejilla sale en blanco. Y vacías hay siempre, porque la batería E2E crea
   *    una categoría por corrida y no las recoge; filtrarlas aquí las mantiene
   *    fuera del mostrador sin depender de que nadie limpie la base.
   *  - Alfabético empuja lo raro al principio («Adhesivos y químicos» antes que
   *    «Herramientas»). Los chips se recorren en horizontal, así que lo que se
   *    ve sin desplazar tiene que ser lo que más se vende.
   *
   * El conteo SUBE por el árbol: una categoría padre sin productos propios pero
   * con hijas surtidas sigue valiendo, porque al filtrar por ella el mostrador
   * devuelve los de sus hijas (ver `categoriaConDescendientes`).
   */
  async listarCategorias(soloConActivos = false) {
    if (!soloConActivos) return this.prisma.categoria.findMany({ orderBy: { nombre: 'asc' } });

    const [categorias, conteos] = await Promise.all([
      this.prisma.categoria.findMany(),
      this.prisma.producto.groupBy({
        by: ['categoriaId'],
        where: { activo: true, categoriaId: { not: null } },
        _count: { _all: true },
      }),
    ]);

    const padreDe = new Map(categorias.map((c) => [c.id, c.padreId]));
    const total = new Map<string, number>();
    for (const g of conteos) {
      if (!g.categoriaId) continue;
      let actual: string | null | undefined = g.categoriaId;
      // `vistos` corta un ciclo en `padre_id`: el modelo no lo impide y aquí
      // colgaría la petición en vez de devolver un error.
      const vistos = new Set<string>();
      while (actual && !vistos.has(actual)) {
        vistos.add(actual);
        total.set(actual, (total.get(actual) ?? 0) + g._count._all);
        actual = padreDe.get(actual);
      }
    }

    return categorias
      .filter((c) => (total.get(c.id) ?? 0) > 0)
      .sort((a, b) => (total.get(b.id) ?? 0) - (total.get(a.id) ?? 0) || a.nombre.localeCompare(b.nombre, 'es'));
  }

  /**
   * Una categoría y TODAS sus descendientes.
   *
   * El árbol de categorías es de dos o tres niveles y de unas pocas decenas de
   * filas, así que se trae entero y se recorre en memoria: sacar los hijos con
   * una consulta recursiva costaría más de escribir y mantener que de ejecutar.
   *
   * Que incluya a las hijas no es un detalle: quien toca «Plomería» en el
   * mostrador espera ver los tubos, que cuelgan de «Plomería › Tubería», no una
   * rejilla vacía porque no hay ningún producto colgado del nodo padre.
   */
  private async categoriaConDescendientes(raizId: string): Promise<string[]> {
    const todas = await this.prisma.categoria.findMany({ select: { id: true, padreId: true } });
    const hijosDe = new Map<string, string[]>();
    for (const c of todas) {
      if (!c.padreId) continue;
      hijosDe.set(c.padreId, [...(hijosDe.get(c.padreId) ?? []), c.id]);
    }
    const out: string[] = [];
    const pendientes = [raizId];
    // `vistos` no es paranoia gratuita: un ciclo en `padre_id` (posible, porque
    // el modelo no lo impide) colgaría el proceso en vez de devolver un error.
    const vistos = new Set<string>();
    while (pendientes.length > 0) {
      const id = pendientes.pop() as string;
      if (vistos.has(id)) continue;
      vistos.add(id);
      out.push(id);
      pendientes.push(...(hijosDe.get(id) ?? []));
    }
    return out;
  }

  /**
   * Productos para la rejilla del mostrador (POS táctil).
   *
   * Con categoría: sus productos activos por orden alfabético, incluidas las
   * subcategorías. Sin categoría: los MÁS VENDIDOS de los últimos 90 días en
   * esa bodega, que es el atajo real del mostrador —en una ferretería la mayor
   * parte de los tiquetes repiten los mismos SKUs—.
   *
   * Si todavía no hay ventas suficientes (instalación recién sembrada, bodega
   * nueva) la lista se COMPLETA por orden alfabético en vez de quedarse corta:
   * una rejilla vacía se lee como «no hay catálogo», que es justo lo contrario
   * de lo que pasa.
   */
  async productosMostrador(opts: {
    bodegaId?: string;
    categoriaId?: string;
    limit?: number;
    verCosto?: boolean;
  }) {
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 24) || 24, 1), 60);
    let ids: string[];

    if (opts.categoriaId) {
      const categorias = await this.categoriaConDescendientes(opts.categoriaId);
      const filas = await this.prisma.producto.findMany({
        where: { activo: true, categoriaId: { in: categorias } },
        orderBy: { nombre: 'asc' },
        take: limit,
        select: { id: true },
      });
      ids = filas.map((f) => f.id);
    } else {
      const desde = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
      const top = await this.prisma.facturaLinea.groupBy({
        by: ['productoId'],
        where: {
          producto: { activo: true },
          factura: {
            estado: { not: 'ANULADA' },
            creadoEn: { gte: desde },
            ...(opts.bodegaId ? { bodegaId: opts.bodegaId } : {}),
          },
        },
        _sum: { cantidadBase: true },
        orderBy: { _sum: { cantidadBase: 'desc' } },
        take: limit,
      });
      ids = top.map((t) => t.productoId);

      if (ids.length < limit) {
        const relleno = await this.prisma.producto.findMany({
          where: { activo: true, id: { notIn: ids } },
          orderBy: { nombre: 'asc' },
          take: limit - ids.length,
          select: { id: true },
        });
        ids = [...ids, ...relleno.map((f) => f.id)];
      }
    }

    if (ids.length === 0) return [];

    const productos = await this.prisma.producto.findMany({
      where: { id: { in: ids } },
      include: { udms: { include: { udm: true } }, categoria: true },
    });
    // `findMany` con un `in` NO respeta el orden de los ids, y aquí el orden ES
    // el dato: es el ranking de más vendidos. Se reordena contra `ids`.
    const porId = new Map(productos.map((p) => [p.id, p]));
    const ordenados = ids.map((id) => porId.get(id)).filter((p): p is (typeof productos)[number] => !!p);

    const visibles = opts.verCosto ? ordenados : ordenados.map((p) => this.omitCosto(p));
    if (!opts.bodegaId) return visibles;

    const stock = await this.stockDe(
      opts.bodegaId,
      ordenados.map((p) => p.id),
    );
    const porProducto = new Map(stock.map((s) => [s.productoId, s.cantidad]));
    return visibles.map((p) => ({ ...p, stock: porProducto.get(p.id) ?? '0' }));
  }

  /**
   * Catálogo completo (incluye productos SIN saldo aún) con el stock total
   * agregado por producto. Alimenta la vista de Productos para que un producto
   * recién creado aparezca aunque todavía no tenga movimientos.
   */
  /**
   * Catálogo completo. Por defecto SOLO los activos: un producto descontinuado
   * mezclado con los vivos hace que el catálogo mienta sobre lo que se vende
   * (y deja a la vista lo que dejaron las pruebas). La pantalla ofrece un
   * interruptor para verlos cuando de verdad hacen falta.
   */
  async listarProductos(verCosto = true, incluirInactivos = false) {
    const productos = await this.prisma.producto.findMany({
      where: incluirInactivos ? {} : { activo: true },
      orderBy: { nombre: 'asc' },
      include: {
        udms: { include: { udm: true } },
        categoria: true,
        saldos: true,
      },
    });
    return productos.map((p) => {
      const stockTotal = p.saldos.reduce((acc, s) => acc + Number(s.cantidad), 0);
      const valor = p.saldos.reduce(
        (acc, s) => acc + Number(s.cantidad) * Number(s.costoPromedio),
        0,
      );
      const { saldos: _saldos, ...rest } = p;
      const base = { ...rest, stockTotal };
      return verCosto ? { ...base, valor } : this.omitCosto(base);
    });
  }

  /** Crea una bodega. Si se marca principal, desmarca las demás. */
  async crearBodega(dto: CrearBodegaDto) {
    const existe = await this.prisma.bodega.findUnique({ where: { codigo: dto.codigo } });
    if (existe) throw new BadRequestException(`Ya existe una bodega con el código ${dto.codigo}`);
    return this.prisma.$transaction(async (tx) => {
      if (dto.esPrincipal) {
        await tx.bodega.updateMany({ where: { esPrincipal: true }, data: { esPrincipal: false } });
      }
      return tx.bodega.create({
        data: {
          codigo: dto.codigo,
          nombre: dto.nombre,
          direccion: dto.direccion,
          ciudad: dto.ciudad,
          esPrincipal: dto.esPrincipal ?? false,
        },
      });
    });
  }

  async crearCategoria(dto: CrearCategoriaDto) {
    return this.prisma.categoria.create({
      data: { nombre: dto.nombre, padreId: dto.padreId },
    });
  }

  async crearUdm(dto: CrearUdmDto) {
    const existe = await this.prisma.unidadMedida.findUnique({ where: { codigo: dto.codigo } });
    if (existe) throw new BadRequestException(`Ya existe una UDM con el código ${dto.codigo}`);
    return this.prisma.unidadMedida.create({ data: { codigo: dto.codigo, nombre: dto.nombre } });
  }

  async listarTraslados() {
    return this.prisma.traslado.findMany({
      orderBy: { creadoEn: 'desc' },
      take: 100,
      include: {
        bodegaOrigen: true,
        bodegaDestino: true,
        lineas: { include: { producto: true } },
      },
    });
  }

  /**
   * Traslado entre bodegas: por cada línea descuenta del origen (TRASLADO_SALIDA)
   * y carga en el destino (TRASLADO_ENTRADA) con el costo promedio del origen,
   * todo en una sola transacción. El anti-sobreventa del kardex protege el origen.
   */
  async crearTraslado(dto: TrasladoDto, usuarioId?: string) {
    if (dto.bodegaOrigenId === dto.bodegaDestinoId) {
      throw new BadRequestException('La bodega de origen y destino deben ser distintas');
    }
    if (!dto.lineas?.length) throw new BadRequestException('El traslado debe tener al menos una línea');

    const [origen, destino] = await Promise.all([
      this.prisma.bodega.findUnique({ where: { id: dto.bodegaOrigenId } }),
      this.prisma.bodega.findUnique({ where: { id: dto.bodegaDestinoId } }),
    ]);
    if (!origen || !destino) throw new NotFoundException('Bodega de origen o destino no encontrada');

    // Convertir cada línea a UDM base antes de abrir la transacción.
    const lineas = await Promise.all(
      dto.lineas.map(async (l) => ({
        productoId: l.productoId,
        cantidadBase: await this.convertirABase(l.productoId, l.udmId, new Decimal(l.cantidad).abs()),
      })),
    );

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.traslado.count();
      const numero = `TR-${String(count + 1).padStart(6, '0')}`;

      const traslado = await tx.traslado.create({
        data: {
          numero,
          bodegaOrigenId: dto.bodegaOrigenId,
          bodegaDestinoId: dto.bodegaDestinoId,
          estado: 'RECIBIDO',
          nota: dto.nota,
          despachadoEn: new Date(),
          recibidoEn: new Date(),
          lineas: {
            create: lineas.map((l) => ({
              productoId: l.productoId,
              cantidadEnviada: l.cantidadBase.toFixed(4),
              cantidadRecibida: l.cantidadBase.toFixed(4),
            })),
          },
        },
        include: { bodegaOrigen: true, bodegaDestino: true, lineas: { include: { producto: true } } },
      });

      for (const l of lineas) {
        const saldoOrigen = await tx.saldoInventario.findUnique({
          where: { productoId_bodegaId: { productoId: l.productoId, bodegaId: dto.bodegaOrigenId } },
        });
        const costo = saldoOrigen ? saldoOrigen.costoPromedio.toString() : 0;

        await this.kardex.registrar(
          {
            productoId: l.productoId,
            bodegaId: dto.bodegaOrigenId,
            tipo: TipoMovimiento.TRASLADO_SALIDA,
            cantidad: l.cantidadBase,
            nota: `Traslado ${numero} → ${destino.nombre}`,
            refTipo: 'TRASLADO',
            refId: traslado.id,
            usuarioId,
          },
          tx,
        );
        await this.kardex.registrar(
          {
            productoId: l.productoId,
            bodegaId: dto.bodegaDestinoId,
            tipo: TipoMovimiento.TRASLADO_ENTRADA,
            cantidad: l.cantidadBase,
            costoUnitario: costo,
            nota: `Traslado ${numero} ← ${origen.nombre}`,
            refTipo: 'TRASLADO',
            refId: traslado.id,
            usuarioId,
          },
          tx,
        );
      }

      return traslado;
    });
  }

  /**
   * Productos cuyo stock total (suma de saldos en todas las bodegas) está en o
   * por debajo del stock mínimo. Alimenta la vista de reorden/alertas.
   */
  /**
   * Productos que llegaron al mínimo. La campana del encabezado la pide en CADA
   * carga de página, así que filtra en SQL y no en memoria.
   *
   * Antes traía TODOS los productos activos con sus saldos, sus UDM y su
   * categoría y descartaba en JavaScript los que estaban por encima del mínimo:
   * ~80 ms por página para, casi siempre, no enseñar nada.
   */
  async alertasReorden() {
    const filas = await this.prisma.$queryRaw<
      Array<{
        id: string; sku: string; nombre: string; categoria: string | null;
        udmBase: string | null; stockTotal: number; stockMinimo: number;
      }>
    >`
      SELECT p.id,
             p.sku,
             p.nombre,
             c.nombre AS categoria,
             u.codigo AS "udmBase",
             COALESCE(s.total, 0)::float8 AS "stockTotal",
             p.stock_minimo::float8 AS "stockMinimo"
      FROM producto p
      LEFT JOIN categoria c ON c.id = p.categoria_id
      LEFT JOIN LATERAL (
        SELECT SUM(si.cantidad) AS total FROM saldo_inventario si WHERE si.producto_id = p.id
      ) s ON TRUE
      LEFT JOIN LATERAL (
        SELECT um.codigo
        FROM producto_udm pu
        JOIN unidad_medida um ON um.id = pu.udm_id
        WHERE pu.producto_id = p.id AND pu.es_base
        LIMIT 1
      ) u ON TRUE
      WHERE p.activo
        AND p.stock_minimo > 0
        AND COALESCE(s.total, 0) <= p.stock_minimo
      ORDER BY (p.stock_minimo - COALESCE(s.total, 0)) DESC`;

    return filas.map((f) => ({ ...f, faltante: Math.max(0, f.stockMinimo - f.stockTotal) }));
  }


  async crearProducto(dto: CrearProductoDto, usuarioId?: string) {
    const tieneBase = dto.udms.filter((u) => u.esBase).length === 1;
    if (!tieneBase) throw new BadRequestException('Debe existir exactamente una UDM base');

    const skuExiste = await this.prisma.producto.findUnique({ where: { sku: dto.sku } });
    if (skuExiste) throw new BadRequestException(`Ya existe un producto con el SKU ${dto.sku}`);

    const cargaInicial = (dto.stockInicial ?? 0) > 0;
    if (cargaInicial && !dto.bodegaInicialId) {
      throw new BadRequestException('Indica la bodega para el stock inicial');
    }

    return this.prisma.$transaction(async (tx) => {
      const producto = await tx.producto.create({
        data: {
          sku: dto.sku,
          nombre: dto.nombre,
          descripcion: dto.descripcion,
          codigoBarras: dto.codigoBarras,
          categoriaId: dto.categoriaId,
          manejaLote: dto.manejaLote ?? false,
          manejaSerie: dto.manejaSerie ?? false,
          esServicio: dto.esServicio ?? false,
          costoPromedio: new Decimal(dto.costoInicial ?? 0).toFixed(4),
          precioVenta: new Decimal(dto.precioVenta ?? 0).toFixed(2),
          stockMinimo: new Decimal(dto.stockMinimo ?? 0).toFixed(4),
          udms: {
            create: dto.udms.map((u) => ({
              udmId: u.udmId,
              factor: new Decimal(u.factor).toFixed(6),
              esBase: u.esBase,
            })),
          },
        },
        include: { udms: { include: { udm: true } }, categoria: true },
      });

      if (cargaInicial) {
        await this.kardex.registrar(
          {
            productoId: producto.id,
            bodegaId: dto.bodegaInicialId!,
            tipo: TipoMovimiento.ENTRADA,
            cantidad: new Decimal(dto.stockInicial!),
            costoUnitario: dto.costoInicial ?? 0,
            nota: 'Carga inicial al crear el producto',
            refTipo: 'ALTA_PRODUCTO',
            refId: producto.id,
            usuarioId,
          },
          tx,
        );
      }

      return producto;
    });
  }

  /**
   * Convierte una cantidad de una UDM seleccionada a la UDM base del producto.
   * cantidadBase = cantidad * factor(udm seleccionada).
   */
  async convertirABase(productoId: string, udmId: string, cantidad: Decimal | number | string) {
    const udm = await this.prisma.productoUdm.findUnique({
      where: { productoId_udmId: { productoId, udmId } },
    });
    if (!udm) throw new BadRequestException('UDM no válida para el producto');
    return new Decimal(cantidad).times(udm.factor.toString());
  }

  /** Ajuste manual de inventario (genera movimiento de kardex, nunca edita saldo a mano). */
  async ajustar(dto: AjusteDto, usuarioId?: string) {
    const producto = await this.prisma.producto.findUnique({ where: { id: dto.productoId } });
    if (!producto) throw new NotFoundException('Producto no encontrado');

    const cantidadBase = await this.convertirABase(
      dto.productoId,
      dto.udmId,
      new Decimal(dto.cantidad).abs(),
    );
    const tipo =
      dto.signo === 'POSITIVO' ? TipoMovimiento.AJUSTE_POSITIVO : TipoMovimiento.AJUSTE_NEGATIVO;

    return this.kardex.registrar({
      productoId: dto.productoId,
      bodegaId: dto.bodegaId,
      tipo,
      cantidad: cantidadBase,
      costoUnitario: dto.costoUnitario,
      nota: dto.motivo,
      refTipo: 'AJUSTE',
      usuarioId,
    });
  }

  /** Kardex de un producto (histórico append-only) con saldo derivado. */
  /** Edita los datos maestros de un producto (no toca stock ni costo → eso va por kardex). */
  async actualizarProducto(id: string, dto: ActualizarProductoDto) {
    const producto = await this.prisma.producto.findUnique({ where: { id } });
    if (!producto) throw new NotFoundException('Producto no encontrado');

    const data: Prisma.ProductoUpdateInput = {};
    if (dto.nombre !== undefined) data.nombre = dto.nombre;
    if (dto.codigoBarras !== undefined) data.codigoBarras = dto.codigoBarras.trim() || null;
    if (dto.categoriaId !== undefined) {
      data.categoria = dto.categoriaId ? { connect: { id: dto.categoriaId } } : { disconnect: true };
    }
    if (dto.precioVenta !== undefined) data.precioVenta = new Decimal(dto.precioVenta).toFixed(2);
    if (dto.stockMinimo !== undefined) data.stockMinimo = new Decimal(dto.stockMinimo).toFixed(4);
    if (dto.activo !== undefined) data.activo = dto.activo;
    if (dto.pesable !== undefined) data.pesable = dto.pesable;
    if (dto.manejaLote !== undefined) data.manejaLote = dto.manejaLote;
    if (dto.manejaSerie !== undefined) data.manejaSerie = dto.manejaSerie;
    if (dto.esServicio !== undefined) data.esServicio = dto.esServicio;

    return this.prisma.producto.update({
      where: { id },
      data,
      include: { udms: { include: { udm: true } }, categoria: true },
    });
  }

  /** Agrega o actualiza una UDM de venta/compra del producto (ej. caja = 12 und). */
  async agregarUdm(productoId: string, dto: AgregarUdmDto) {
    const producto = await this.prisma.producto.findUnique({ where: { id: productoId } });
    if (!producto) throw new NotFoundException('Producto no encontrado');
    const existente = await this.prisma.productoUdm.findUnique({
      where: { productoId_udmId: { productoId, udmId: dto.udmId } },
    });
    if (existente?.esBase) {
      throw new BadRequestException('La UDM base no se edita por aquí (su factor es 1)');
    }
    const factor = new Decimal(dto.factor).toFixed(6);
    return this.prisma.productoUdm.upsert({
      where: { productoId_udmId: { productoId, udmId: dto.udmId } },
      update: { factor },
      create: { productoId, udmId: dto.udmId, factor, esBase: false },
      include: { udm: true },
    });
  }

  /** Quita una UDM no-base del producto. */
  async eliminarUdm(productoId: string, udmId: string) {
    const pu = await this.prisma.productoUdm.findUnique({
      where: { productoId_udmId: { productoId, udmId } },
    });
    if (!pu) throw new NotFoundException('La UDM no está asignada al producto');
    if (pu.esBase) throw new BadRequestException('No se puede eliminar la UDM base');
    await this.prisma.productoUdm.delete({
      where: { productoId_udmId: { productoId, udmId } },
    });
    return { ok: true };
  }

  // ──────────────────────── Códigos de barras (RF-INV-08) ────────────────────────

  /** Lista los códigos de barras de un producto (con su UDM opcional). */
  async listarCodigos(productoId: string) {
    return this.prisma.codigoBarrasProducto.findMany({
      where: { productoId },
      include: { udm: { select: { codigo: true, nombre: true } } },
      orderBy: { creadoEn: 'asc' },
    });
  }

  /** Agrega un código de barras (EAN/UPC o PLU de balanza) a un producto. */
  async agregarCodigo(productoId: string, codigo: string, udmId?: string) {
    const producto = await this.prisma.producto.findUnique({ where: { id: productoId } });
    if (!producto) throw new NotFoundException('Producto no encontrado');
    const limpio = codigo.trim();
    if (!limpio) throw new BadRequestException('Código vacío');
    const dup = await this.prisma.codigoBarrasProducto.findUnique({ where: { codigo: limpio } });
    if (dup) throw new BadRequestException('Ese código ya está registrado en otro producto');
    return this.prisma.codigoBarrasProducto.create({
      data: { productoId, codigo: limpio, udmId: udmId || null },
      include: { udm: { select: { codigo: true, nombre: true } } },
    });
  }

  async eliminarCodigo(productoId: string, codigoId: string) {
    const c = await this.prisma.codigoBarrasProducto.findUnique({ where: { id: codigoId } });
    if (!c || c.productoId !== productoId) throw new NotFoundException('Código no encontrado');
    await this.prisma.codigoBarrasProducto.delete({ where: { id: codigoId } });
    return { ok: true };
  }

  /**
   * Resuelve un código escaneado a un producto listo para el carrito.
   * Soporta EAN-13 de balanza (peso embebido, RF-POS-11): si la báscula está
   * activa y el código empieza por el prefijo configurado, se extrae el PLU y
   * el peso. En otro caso, búsqueda exacta por multi-código o `codigoBarras`.
   */
  async buscarPorCodigo(codigo: string, verCosto = true) {
    const cod = codigo.trim();
    if (!cod) throw new NotFoundException('Código vacío');

    const cfg = await this.prisma.configuracionEmpresa.findFirst({
      select: { basculaActiva: true, basculaPrefijo: true, basculaDivisorPeso: true },
    });

    // ── Etiqueta de balanza (EAN-13 tipo 2, peso embebido) ──
    if (
      cfg?.basculaActiva &&
      /^\d{13}$/.test(cod) &&
      cfg.basculaPrefijo &&
      cod.startsWith(cfg.basculaPrefijo)
    ) {
      const p = cfg.basculaPrefijo.length;
      const plu = cod.substring(p, p + 5); // 5 dígitos de PLU/ítem
      const pesoRaw = cod.substring(p + 5, 12); // 5 dígitos de peso
      const peso = new Decimal(pesoRaw).div(cfg.basculaDivisorPeso || 1000);
      const producto = await this.productoPorPlu(plu, verCosto);
      if (producto) {
        const base = producto.udms?.find((u) => u.esBase);
        return {
          producto,
          cantidad: peso.toNumber(),
          udmId: base?.udmId ?? '',
          esBascula: true,
        };
      }
      // Si no cuadra el PLU, cae al match exacto por si acaso.
    }

    // ── Multi-código exacto (puede traer UDM asociada) ──
    const multi = await this.prisma.codigoBarrasProducto.findUnique({
      where: { codigo: cod },
      include: { producto: { include: { udms: { include: { udm: true } }, categoria: true } } },
    });
    if (multi) {
      const base = multi.producto.udms.find((u) => u.esBase);
      return {
        producto: verCosto ? multi.producto : this.omitCosto(multi.producto),
        cantidad: 1,
        udmId: multi.udmId ?? base?.udmId ?? '',
        esBascula: false,
      };
    }

    // ── codigoBarras principal del producto ──
    const producto = await this.prisma.producto.findFirst({
      where: { codigoBarras: cod, activo: true },
      include: { udms: { include: { udm: true } }, categoria: true },
    });
    if (producto) {
      const base = producto.udms.find((u) => u.esBase);
      return {
        producto: verCosto ? producto : this.omitCosto(producto),
        cantidad: 1,
        udmId: base?.udmId ?? '',
        esBascula: false,
      };
    }

    throw new NotFoundException(`Sin producto para el código ${cod}`);
  }

  /** Busca el producto de una etiqueta de balanza por su PLU (5 dígitos). */
  private async productoPorPlu(plu: string, verCosto: boolean) {
    const sinCeros = String(Number(plu)); // 00042 → "42"
    const multi = await this.prisma.codigoBarrasProducto.findFirst({
      where: { codigo: { in: [plu, sinCeros] } },
      include: { producto: { include: { udms: { include: { udm: true } }, categoria: true } } },
    });
    if (multi) return verCosto ? multi.producto : this.omitCosto(multi.producto);
    const prod = await this.prisma.producto.findFirst({
      where: { codigoBarras: { in: [plu, sinCeros] }, activo: true },
      include: { udms: { include: { udm: true } }, categoria: true },
    });
    return prod ? (verCosto ? prod : this.omitCosto(prod)) : null;
  }

  // ──────────────────────── Toma física (RF-INV-09) ────────────────────────

  /**
   * Genera la planilla de conteo: toma un snapshot del saldo actual de cada
   * producto de la bodega (opcionalmente de una categoría). El conteo se
   * captura luego y al postear cada diferencia genera un AJUSTE en el kardex.
   */
  async crearToma(dto: CrearTomaDto, usuarioId?: string) {
    const bodega = await this.prisma.bodega.findUnique({ where: { id: dto.bodegaId } });
    if (!bodega) throw new NotFoundException('Bodega no encontrada');

    const saldos = await this.prisma.saldoInventario.findMany({
      where: {
        bodegaId: dto.bodegaId,
        ...(dto.categoriaId ? { producto: { categoriaId: dto.categoriaId } } : {}),
      },
    });
    if (saldos.length === 0) {
      throw new BadRequestException('La bodega no tiene productos con saldo para contar');
    }

    const numero = await this.siguienteNumero('TF', (tx) => tx.tomaFisica.count());
    const toma = await this.prisma.tomaFisica.create({
      data: {
        numero,
        bodegaId: dto.bodegaId,
        estado: 'EN_CONTEO',
        nota: dto.nota,
        usuarioId,
        lineas: {
          create: saldos.map((s) => ({
            productoId: s.productoId,
            cantidadSistema: s.cantidad,
          })),
        },
      },
    });
    return this.obtenerToma(toma.id);
  }

  async listarTomas() {
    const tomas = await this.prisma.tomaFisica.findMany({
      include: { bodega: { select: { nombre: true } }, _count: { select: { lineas: true } } },
      orderBy: { creadoEn: 'desc' },
    });
    return tomas.map((t) => ({
      id: t.id,
      numero: t.numero,
      bodega: t.bodega.nombre,
      estado: t.estado,
      items: t._count.lineas,
      nota: t.nota,
      posteadaEn: t.posteadaEn,
      creadoEn: t.creadoEn,
    }));
  }

  async obtenerToma(id: string) {
    const toma = await this.prisma.tomaFisica.findUnique({
      where: { id },
      include: {
        bodega: { select: { id: true, nombre: true } },
        lineas: {
          include: { producto: { select: { nombre: true, sku: true } } },
          orderBy: { producto: { nombre: 'asc' } },
        },
      },
    });
    if (!toma) throw new NotFoundException('Toma física no encontrada');
    return toma;
  }

  /** Guarda las cantidades contadas y calcula la diferencia por línea. */
  async contarToma(id: string, lineas: { productoId: string; cantidadContada: number }[]) {
    const toma = await this.prisma.tomaFisica.findUnique({ where: { id }, include: { lineas: true } });
    if (!toma) throw new NotFoundException('Toma física no encontrada');
    if (toma.estado !== 'EN_CONTEO' && toma.estado !== 'CONCILIADA') {
      throw new BadRequestException('La toma no admite conteo en su estado actual');
    }
    const porProducto = new Map(toma.lineas.map((l) => [l.productoId, l]));
    await this.prisma.$transaction(
      lineas
        .filter((l) => porProducto.has(l.productoId))
        .map((l) => {
          const linea = porProducto.get(l.productoId)!;
          const contada = new Decimal(l.cantidadContada);
          const diferencia = contada.minus(linea.cantidadSistema.toString());
          return this.prisma.tomaFisicaLinea.update({
            where: { tomaFisicaId_productoId: { tomaFisicaId: id, productoId: l.productoId } },
            data: { cantidadContada: contada.toFixed(4), diferencia: diferencia.toFixed(4) },
          });
        }),
    );
    await this.prisma.tomaFisica.update({ where: { id }, data: { estado: 'CONCILIADA' } });
    return this.obtenerToma(id);
  }

  /** Postea las diferencias como AJUSTE_± en el kardex (append-only). */
  async postearToma(id: string, usuarioId?: string) {
    const toma = await this.prisma.tomaFisica.findUnique({ where: { id }, include: { lineas: true } });
    if (!toma) throw new NotFoundException('Toma física no encontrada');
    if (toma.estado === 'POSTEADA') throw new BadRequestException('La toma ya fue posteada');
    if (toma.estado === 'ANULADA') throw new BadRequestException('La toma está anulada');

    const conDiferencia = toma.lineas.filter(
      (l) => l.cantidadContada !== null && l.diferencia !== null && !new Decimal(l.diferencia.toString()).isZero(),
    );

    await this.prisma.$transaction(async (tx) => {
      for (const l of conDiferencia) {
        const dif = new Decimal(l.diferencia!.toString());
        const saldo = await tx.saldoInventario.findUnique({
          where: { productoId_bodegaId: { productoId: l.productoId, bodegaId: toma.bodegaId } },
          select: { costoPromedio: true },
        });
        const mov = await this.kardex.registrar(
          {
            productoId: l.productoId,
            bodegaId: toma.bodegaId,
            tipo: dif.isPositive() ? TipoMovimiento.AJUSTE_POSITIVO : TipoMovimiento.AJUSTE_NEGATIVO,
            cantidad: dif.abs(),
            costoUnitario: saldo ? new Decimal(saldo.costoPromedio.toString()) : 0,
            refTipo: 'TOMA_FISICA',
            refId: id,
            nota: `Ajuste toma física ${toma.numero}`,
            usuarioId,
          },
          tx,
        );
        await tx.tomaFisicaLinea.update({
          where: { id: l.id },
          data: { ajusteMovimientoId: mov.id },
        });
      }
      await tx.tomaFisica.update({
        where: { id },
        data: { estado: 'POSTEADA', posteadaEn: new Date() },
      });
    });

    return this.obtenerToma(id);
  }

  // ──────────────────────── Mermas / averías (RF-INV-10) ────────────────────────

  async crearMerma(dto: CrearMermaDto, usuarioId?: string, verCosto = true) {
    const bodega = await this.prisma.bodega.findUnique({ where: { id: dto.bodegaId } });
    if (!bodega) throw new NotFoundException('Bodega no encontrada');
    if (dto.lineas.length === 0) throw new BadRequestException('Agrega al menos un producto');

    // Resuelve cantidad base y costo snapshot por línea (fuera de la tx).
    const preparadas: { productoId: string; cantidadBase: Decimal; costo: Decimal }[] = [];
    for (const l of dto.lineas) {
      const udm = await this.prisma.productoUdm.findUnique({
        where: { productoId_udmId: { productoId: l.productoId, udmId: l.udmId } },
      });
      if (!udm) throw new BadRequestException('UDM no válida para el producto');
      const cantidadBase = new Decimal(l.cantidad).times(udm.factor.toString());
      const saldo = await this.prisma.saldoInventario.findUnique({
        where: { productoId_bodegaId: { productoId: l.productoId, bodegaId: dto.bodegaId } },
        select: { costoPromedio: true },
      });
      preparadas.push({
        productoId: l.productoId,
        cantidadBase,
        costo: saldo ? new Decimal(saldo.costoPromedio.toString()) : new Decimal(0),
      });
    }
    const total = preparadas.reduce((a, p) => a.plus(p.cantidadBase.times(p.costo)), new Decimal(0));
    const numero = await this.siguienteNumero('MER', (tx) => tx.merma.count());

    const mermaId = await this.prisma.$transaction(async (tx) => {
      const merma = await tx.merma.create({
        data: {
          numero,
          bodegaId: dto.bodegaId,
          causal: dto.causal as CausalMerma,
          nota: dto.nota,
          total: total.toFixed(2),
          usuarioId,
        },
      });
      for (const p of preparadas) {
        // Anti-sobreventa: no se puede dar de baja más de lo que hay.
        const mov = await this.kardex.registrar(
          {
            productoId: p.productoId,
            bodegaId: dto.bodegaId,
            tipo: TipoMovimiento.AJUSTE_NEGATIVO,
            cantidad: p.cantidadBase,
            costoUnitario: p.costo,
            refTipo: 'MERMA',
            refId: merma.id,
            nota: `Merma ${numero} (${dto.causal})`,
            usuarioId,
          },
          tx,
        );
        await tx.mermaLinea.create({
          data: {
            mermaId: merma.id,
            productoId: p.productoId,
            cantidad: p.cantidadBase.toFixed(4),
            costoUnitario: p.costo.toFixed(4),
            movimientoId: mov.id,
          },
        });
      }
      return merma.id;
    });

    return this.obtenerMerma(mermaId, verCosto);
  }

  async listarMermas(verCosto = true) {
    const mermas = await this.prisma.merma.findMany({
      include: { bodega: { select: { nombre: true } }, _count: { select: { lineas: true } } },
      orderBy: { creadoEn: 'desc' },
    });
    return mermas.map((m) => ({
      id: m.id,
      numero: m.numero,
      bodega: m.bodega.nombre,
      causal: m.causal,
      items: m._count.lineas,
      total: verCosto ? Number(m.total) : null,
      nota: m.nota,
      creadoEn: m.creadoEn,
    }));
  }

  async obtenerMerma(id: string, verCosto = true) {
    const m = await this.prisma.merma.findUnique({
      where: { id },
      include: {
        bodega: { select: { id: true, nombre: true } },
        lineas: { include: { producto: { select: { nombre: true, sku: true } } } },
      },
    });
    if (!m) throw new NotFoundException('Merma no encontrada');
    if (verCosto) return m;
    const { total: _t, ...rest } = m;
    return { ...rest, total: null, lineas: m.lineas.map(({ costoUnitario: _c, ...l }) => l) };
  }

  /** Numerador simple por prefijo (TF-000001, MER-000001) dentro de una tx. */
  private async siguienteNumero(
    prefijo: string,
    contar: (tx: PrismaService) => Promise<number>,
  ): Promise<string> {
    const n = await contar(this.prisma);
    return `${prefijo}-${String(n + 1).padStart(6, '0')}`;
  }

  async kardexProducto(productoId: string, bodegaId?: string, verCosto = true) {
    const where: Prisma.MovimientoInventarioWhereInput = { productoId };
    if (bodegaId) where.bodegaId = bodegaId;
    const movimientos = await this.prisma.movimientoInventario.findMany({
      where,
      orderBy: { creadoEn: 'asc' },
      include: { bodega: true, lote: true, serie: true },
    });
    if (verCosto) return movimientos;
    return movimientos.map((m) => {
      const { costoUnitario: _c, ...rest } = m;
      return rest;
    });
  }

  // ── Cargue masivo del catálogo ──────────────────────────────────────────────

  /** Tope por llamada. Un archivo más grande se parte desde la UI. */
  private static readonly IMPORT_MAX_FILAS = 2000;

  /**
   * Cargue masivo de productos. Sin esto no se puede montar un cliente real:
   * una ferretería llega con miles de SKUs en un Excel.
   *
   * Va en dos tiempos. Con `confirmar:false` (por defecto) **solo valida** y
   * devuelve el informe fila por fila: es la previa que el usuario revisa antes
   * de que nada toque la base.
   *
   * Al aplicar, cada fila va en su PROPIA transacción a propósito. Un archivo
   * de 3.000 productos no cabe en una sola sin agotar el timeout, y si la fila
   * 2.000 viene mala es mejor quedarse con 1.999 productos buenos y un informe
   * de qué corregir que perderlo todo. Reimportar es seguro: manda el SKU, así
   * que el archivo corregido actualiza en vez de duplicar.
   *
   * ⚠️ Regla que evita el error más caro: **`stockInicial` solo aplica a
   * productos nuevos**. Si el SKU ya existe se ignora y se avisa — si no,
   * reimportar el mismo archivo duplicaría las existencias. Para mover
   * cantidades de un producto que ya existe están los ajustes y la toma física.
   */
  async importarProductos(dto: ImportarProductosDto, usuarioId?: string) {
    const filas = dto.filas ?? [];
    if (filas.length === 0) throw new BadRequestException('El archivo no trae filas');
    if (filas.length > InventarioService.IMPORT_MAX_FILAS) {
      throw new BadRequestException(
        `Máximo ${InventarioService.IMPORT_MAX_FILAS} filas por cargue: parte el archivo`,
      );
    }

    const skus = [...new Set(filas.map((f) => (f.sku ?? '').trim()).filter(Boolean))];
    const codigos = [...new Set(filas.map((f) => (f.codigoBarras ?? '').trim()).filter(Boolean))];

    const [existentes, udms, bodegas, categorias, conCodigo] = await Promise.all([
      this.prisma.producto.findMany({ where: { sku: { in: skus } }, select: { id: true, sku: true } }),
      this.prisma.unidadMedida.findMany({ select: { id: true, codigo: true } }),
      this.prisma.bodega.findMany({ where: { activa: true }, select: { id: true, codigo: true } }),
      this.prisma.categoria.findMany({ select: { id: true, nombre: true } }),
      codigos.length
        ? this.prisma.producto.findMany({
            where: { codigoBarras: { in: codigos } },
            select: { sku: true, codigoBarras: true },
          })
        : Promise.resolve([]),
    ]);

    const porSku = new Map(existentes.map((p) => [p.sku, p]));
    const porUdm = new Map(udms.map((u) => [u.codigo.toUpperCase(), u]));
    const porBodega = new Map(bodegas.map((b) => [b.codigo.toUpperCase(), b]));
    const porCategoria = new Map(categorias.map((c) => [c.nombre.trim().toLowerCase(), c]));
    const codigoDeOtro = new Map(conCodigo.map((p) => [p.codigoBarras!, p.sku]));

    type Resultado = {
      fila: number;
      sku: string;
      nombre: string;
      accion: 'crear' | 'actualizar' | 'error';
      motivo?: string;
      avisos: string[];
    };

    const vistos = new Set<string>();
    const codigosVistos = new Set<string>();
    const informe: Resultado[] = [];

    filas.forEach((f, i) => {
      const sku = (f.sku ?? '').trim();
      const nombre = (f.nombre ?? '').trim();
      const r: Resultado = { fila: i + 1, sku, nombre, accion: 'crear', avisos: [] };
      const error = (motivo: string) => {
        r.accion = 'error';
        r.motivo = motivo;
      };

      if (!sku) error('Falta el SKU');
      else if (vistos.has(sku)) error(`El SKU ${sku} está repetido en el archivo`);
      else vistos.add(sku);

      const existe = sku ? porSku.get(sku) : undefined;
      if (r.accion !== 'error') r.accion = existe ? 'actualizar' : 'crear';

      if (r.accion === 'crear' && !nombre) error('Un producto nuevo necesita nombre');

      // Unidad base: obligatoria al crear, y siempre tiene que existir.
      const codUdm = (f.udm ?? '').trim().toUpperCase();
      if (r.accion === 'crear') {
        const udm = porUdm.get(codUdm || 'UND');
        if (!udm) {
          error(
            codUdm
              ? `La unidad "${f.udm}" no existe (hay: ${[...porUdm.keys()].join(', ')})`
              : 'No existe la unidad UND: indica la columna "udm"',
          );
        }
      } else if (codUdm && !porUdm.get(codUdm)) {
        r.avisos.push(`La unidad "${f.udm}" no existe; no se cambió`);
      }

      // Código de barras: no puede chocar con otro producto ni repetirse.
      const cb = (f.codigoBarras ?? '').trim();
      if (cb && r.accion !== 'error') {
        const dueno = codigoDeOtro.get(cb);
        if (dueno && dueno !== sku) error(`El código de barras ${cb} ya es del producto ${dueno}`);
        else if (codigosVistos.has(cb)) error(`El código de barras ${cb} está repetido en el archivo`);
        else codigosVistos.add(cb);
      }

      // Stock inicial: solo para productos nuevos, y con bodega válida.
      const stock = Number(f.stockInicial ?? 0);
      if (stock > 0 && r.accion === 'actualizar') {
        r.avisos.push('El producto ya existía: no se tocó su stock (usa ajustes o toma física)');
      }
      if (stock > 0 && r.accion === 'crear') {
        const codBod = (f.bodega ?? '').trim().toUpperCase();
        if (!codBod) error('Hay stock inicial pero falta la bodega');
        else if (!porBodega.get(codBod)) {
          error(`La bodega "${f.bodega}" no existe (hay: ${[...porBodega.keys()].join(', ')})`);
        }
      }

      if (f.precioVenta === undefined && r.accion === 'crear') {
        r.avisos.push('Sin precio de venta: el POS lo mostrará en $0');
      }

      informe.push(r);
    });

    const resumen = {
      total: informe.length,
      crear: informe.filter((r) => r.accion === 'crear').length,
      actualizar: informe.filter((r) => r.accion === 'actualizar').length,
      errores: informe.filter((r) => r.accion === 'error').length,
      avisos: informe.filter((r) => r.avisos.length > 0).length,
    };

    if (!dto.confirmar) return { aplicado: false, resumen, filas: informe };

    // ── Aplicar ──
    // Las categorías nuevas se crean ANTES del bucle: si dos filas comparten
    // categoría, crearla dentro de cada una dejaría duplicados con el mismo
    // nombre (`categoria.nombre` no es único).
    const nuevasCategorias = [
      ...new Set(
        filas
          .map((f) => (f.categoria ?? '').trim())
          .filter((n) => n && !porCategoria.has(n.toLowerCase())),
      ),
    ];
    for (const nombre of nuevasCategorias) {
      const creada = await this.prisma.categoria.create({ data: { nombre }, select: { id: true, nombre: true } });
      porCategoria.set(nombre.toLowerCase(), creada);
    }

    let creados = 0;
    let actualizados = 0;
    for (const r of informe) {
      if (r.accion === 'error') continue;
      const f = filas[r.fila - 1]!;
      const categoriaId = f.categoria?.trim()
        ? (porCategoria.get(f.categoria.trim().toLowerCase())?.id ?? null)
        : undefined;
      const iva = f.iva ? (f.iva as ClasificacionIva) : undefined;

      try {
        if (r.accion === 'crear') {
          const udmId = porUdm.get((f.udm ?? '').trim().toUpperCase() || 'UND')!.id;
          const bodegaId = porBodega.get((f.bodega ?? '').trim().toUpperCase())?.id;
          const stock = Number(f.stockInicial ?? 0);

          await this.prisma.$transaction(async (tx) => {
            const producto = await tx.producto.create({
              data: {
                sku: r.sku,
                nombre: r.nombre,
                codigoBarras: f.codigoBarras?.trim() || null,
                categoriaId: categoriaId ?? null,
                clasificacionIva: iva ?? ClasificacionIva.GRAVADO_19,
                costoPromedio: new Decimal(f.costo ?? 0).toFixed(4),
                precioVenta: new Decimal(f.precioVenta ?? 0).toFixed(2),
                stockMinimo: new Decimal(f.stockMinimo ?? 0).toFixed(4),
                udms: { create: [{ udmId, factor: '1.000000', esBase: true }] },
              },
              select: { id: true },
            });
            if (stock > 0 && bodegaId) {
              await this.kardex.registrar(
                {
                  productoId: producto.id,
                  bodegaId,
                  tipo: TipoMovimiento.ENTRADA,
                  cantidad: new Decimal(stock),
                  costoUnitario: f.costo ?? 0,
                  nota: 'Carga inicial (importación masiva)',
                  refTipo: 'IMPORTACION',
                  refId: producto.id,
                  usuarioId,
                },
                tx,
              );
            }
          });
          creados++;
        } else {
          // El costo NO se toca: lo calcula el kardex por promedio ponderado.
          await this.prisma.producto.update({
            where: { sku: r.sku },
            data: {
              ...(r.nombre ? { nombre: r.nombre } : {}),
              ...(f.codigoBarras?.trim() ? { codigoBarras: f.codigoBarras.trim() } : {}),
              ...(categoriaId !== undefined ? { categoriaId } : {}),
              ...(iva ? { clasificacionIva: iva } : {}),
              ...(f.precioVenta !== undefined
                ? { precioVenta: new Decimal(f.precioVenta).toFixed(2) }
                : {}),
              ...(f.stockMinimo !== undefined
                ? { stockMinimo: new Decimal(f.stockMinimo).toFixed(4) }
                : {}),
            },
          });
          actualizados++;
        }
      } catch (e) {
        r.accion = 'error';
        r.motivo = `No se pudo guardar: ${(e as Error).message.slice(0, 160)}`;
        resumen.errores++;
      }
    }

    return {
      aplicado: true,
      resumen: { ...resumen, creados, actualizados, categoriasNuevas: nuevasCategorias.length },
      filas: informe,
    };
  }

  // ── Ajuste masivo de precios ────────────────────────────────────────────────

  /** Tope de la previa. El ajuste sí se aplica a todo lo que caiga en el filtro. */
  private static readonly PREVIA_MAX = 300;

  /**
   * Sube o baja precios en bloque. Es lo que más hacen las ferreterías: cada
   * vez que un proveedor sube lista hay que reajustar una categoría entera, y
   * hacerlo producto por producto es inviable con miles de SKUs.
   *
   * Dos modos:
   *  - `porcentaje`: precio nuevo = precio actual × (1 + valor%).
   *  - `margen`: precio nuevo = **costo promedio** × (1 + valor%). Este es el
   *    que se usa tras una subida del proveedor: el costo ya subió solo con las
   *    compras (promedio ponderado del kardex) y esto le devuelve el margen.
   *
   * Igual que la importación, va en dos tiempos: sin `confirmar` devuelve la
   * previa con el precio viejo y el nuevo de cada producto. Cambiar precios a
   * ciegas es de las pocas operaciones que se sienten en la caja el mismo día.
   */
  async ajusteMasivoPrecios(dto: AjusteMasivoPreciosDto) {
    const where: Prisma.ProductoWhereInput = {
      activo: true,
      esServicio: false,
      ...(dto.categoriaId ? { categoriaId: dto.categoriaId } : {}),
      ...(dto.texto?.trim()
        ? {
            OR: [
              { nombre: { contains: dto.texto.trim(), mode: 'insensitive' as const } },
              { sku: { contains: dto.texto.trim(), mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };

    const productos = await this.prisma.producto.findMany({
      where,
      select: { id: true, sku: true, nombre: true, precioVenta: true, costoPromedio: true },
      orderBy: { nombre: 'asc' },
    });

    const factor = new Decimal(dto.valor).dividedBy(100).plus(1);
    const paso = new Decimal(dto.redondearA ?? 0);

    const redondear = (v: Decimal) =>
      paso.greaterThan(0) ? v.dividedBy(paso).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(paso) : v;

    type Cambio = { id: string; sku: string; nombre: string; precioActual: string; precioNuevo: string; motivo?: string };
    const cambios: Cambio[] = [];
    const omitidos: Cambio[] = [];

    for (const p of productos) {
      const actual = new Decimal(p.precioVenta.toString());
      const base = dto.modo === 'margen' ? new Decimal(p.costoPromedio.toString()) : actual;

      // Sin base no hay nada que ajustar: un porcentaje sobre 0 sigue en 0 y
      // dejaría el producto vendiéndose gratis sin que nadie se entere.
      if (base.lessThanOrEqualTo(0)) {
        omitidos.push({
          id: p.id, sku: p.sku, nombre: p.nombre,
          precioActual: actual.toFixed(2), precioNuevo: actual.toFixed(2),
          motivo: dto.modo === 'margen' ? 'Sin costo promedio (nunca se ha comprado)' : 'Sin precio de venta actual',
        });
        continue;
      }

      const nuevo = redondear(base.times(factor)).toDecimalPlaces(2);
      if (nuevo.equals(actual)) continue; // no ensuciar el informe con lo que no cambia

      cambios.push({
        id: p.id, sku: p.sku, nombre: p.nombre,
        precioActual: actual.toFixed(2), precioNuevo: nuevo.toFixed(2),
      });
    }

    const resumen = {
      alcanzados: productos.length,
      cambian: cambios.length,
      omitidos: omitidos.length,
      sinCambio: productos.length - cambios.length - omitidos.length,
    };

    if (!dto.confirmar) {
      return {
        aplicado: false,
        resumen,
        // La previa se recorta para no devolver miles de filas al navegador;
        // el resumen sí cuenta TODO lo que se va a tocar.
        cambios: cambios.slice(0, InventarioService.PREVIA_MAX),
        omitidos: omitidos.slice(0, InventarioService.PREVIA_MAX),
        recortada: cambios.length > InventarioService.PREVIA_MAX,
      };
    }

    // Un update por producto (precios distintos), en lotes para no abrir una
    // transacción gigante ni saturar el pool de conexiones.
    const LOTE = 100;
    for (let i = 0; i < cambios.length; i += LOTE) {
      const lote = cambios.slice(i, i + LOTE);
      await this.prisma.$transaction(
        lote.map((c) =>
          this.prisma.producto.update({
            where: { id: c.id },
            data: { precioVenta: c.precioNuevo },
          }),
        ),
      );
    }

    return {
      aplicado: true,
      resumen,
      cambios: cambios.slice(0, InventarioService.PREVIA_MAX),
      omitidos: omitidos.slice(0, InventarioService.PREVIA_MAX),
      recortada: cambios.length > InventarioService.PREVIA_MAX,
    };
  }

  /** Piezas que componen un kit, con la existencia actual de cada una. */
  async listarComponentesKit(kitId: string, bodegaId?: string) {
    const componentes = await this.prisma.kitComponente.findMany({
      where: { productoKitId: kitId },
      include: {
        productoComponente: {
          select: { id: true, sku: true, nombre: true, esServicio: true, activo: true },
        },
      },
    });
    if (!bodegaId) {
      return componentes.map((c) => ({
        productoComponenteId: c.productoComponenteId,
        cantidad: c.cantidad.toString(),
        producto: c.productoComponente,
      }));
    }
    const saldos = await this.prisma.saldoInventario.findMany({
      where: { bodegaId, productoId: { in: componentes.map((c) => c.productoComponenteId) } },
      select: { productoId: true, cantidad: true },
    });
    const saldoDe = new Map(saldos.map((s) => [s.productoId, s.cantidad.toString()]));
    return componentes.map((c) => ({
      productoComponenteId: c.productoComponenteId,
      cantidad: c.cantidad.toString(),
      producto: c.productoComponente,
      stock: saldoDe.get(c.productoComponenteId) ?? '0',
    }));
  }

  /**
   * Define de una vez la lista de piezas de un kit (RF-INV-04). La lista que
   * llega REEMPLAZA a la anterior; mandar una lista vacía deja de ser kit.
   *
   * `esKit` se deriva de la lista en la misma transacción en vez de dejarlo al
   * editor del producto: un producto marcado como kit pero sin piezas no se
   * puede vender (la venta lo rechaza), y ese estado no debería existir.
   */
  async definirKit(kitId: string, componentes: Array<{ productoComponenteId: string; cantidad: number }>) {
    const kit = await this.prisma.producto.findUnique({
      where: { id: kitId },
      select: { id: true, nombre: true, esServicio: true, manejaLote: true, manejaSerie: true },
    });
    if (!kit) throw new NotFoundException('Producto no encontrado');

    if (componentes.length) {
      if (kit.esServicio) {
        throw new BadRequestException(`${kit.nombre} es un servicio: no puede ser un kit`);
      }
      // Un kit no entra al kardex, así que su propio lote o serie nunca se
      // movería: la trazabilidad vive en las piezas.
      if (kit.manejaLote || kit.manejaSerie) {
        throw new BadRequestException(
          `${kit.nombre} maneja lote o serie: no puede ser un kit, porque el kit no entra al inventario (la trazabilidad va en las piezas)`,
        );
      }
      // Si este producto ya es pieza de otro kit, convertirlo en kit crearía un
      // kit anidado, que la venta rechaza. Mejor impedirlo aquí.
      const usadoComoPieza = await this.prisma.kitComponente.findFirst({
        where: { productoComponenteId: kitId },
        include: { productoKit: { select: { nombre: true } } },
      });
      if (usadoComoPieza) {
        throw new BadRequestException(
          `${kit.nombre} ya es una pieza del kit ${usadoComoPieza.productoKit.nombre}: no se pueden anidar kits`,
        );
      }
    }

    const ids = componentes.map((c) => c.productoComponenteId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Hay una pieza repetida: súmale la cantidad en vez de repetirla');
    }
    if (ids.includes(kitId)) {
      throw new BadRequestException('Un kit no puede contener al propio kit');
    }

    if (ids.length) {
      const piezas = await this.prisma.producto.findMany({
        where: { id: { in: ids } },
        select: { id: true, nombre: true, activo: true, esKit: true, manejaSerie: true },
      });
      if (piezas.length !== ids.length) {
        throw new BadRequestException('Alguna de las piezas no existe');
      }
      for (const p of piezas) {
        if (!p.activo) throw new BadRequestException(`La pieza ${p.nombre} está descontinuada`);
        if (p.esKit) throw new BadRequestException(`${p.nombre} es un kit: no se pueden anidar kits`);
        // Coherente con la venta: elegir la serie de cada pieza al vender un
        // kit no tiene interfaz posible en el mostrador.
        if (p.manejaSerie) {
          throw new BadRequestException(
            `${p.nombre} maneja series y no puede ir dentro de un kit`,
          );
        }
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.kitComponente.deleteMany({ where: { productoKitId: kitId } });
      if (componentes.length) {
        await tx.kitComponente.createMany({
          data: componentes.map((c) => ({
            productoKitId: kitId,
            productoComponenteId: c.productoComponenteId,
            cantidad: new Decimal(c.cantidad).toFixed(4),
          })),
        });
      }
      await tx.producto.update({
        where: { id: kitId },
        data: { esKit: componentes.length > 0 },
      });
    });

    return this.listarComponentesKit(kitId);
  }
}
