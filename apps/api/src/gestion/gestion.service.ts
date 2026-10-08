import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TipoDocumentoFiscal } from '@ferreteria/db';
import { PrismaService } from '../prisma/prisma.service';
import {
  ActualizarResolucionDto,
  CrearEmpleadoDto,
  CrearResolucionDto,
  ActualizarTerceroDto,
  CrearTerceroDto,
} from './gestion.dto';

/**
 * `2026-08-27` → el primer (o el último) instante de ESE día en la hora del
 * servidor. `new Date('2026-08-27')` sería medianoche UTC, que en Colombia
 * (UTC-5) cae el día 26 a las 7 p. m.: pedir «hoy» devolvía las facturas de
 * ayer por la tarde y se comía las de hoy después de las 7.
 */
function diaLocal(fecha: string, borde: 'inicio' | 'fin'): Date {
  const soloFecha = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  if (!soloFecha) return new Date(fecha);
  const [, a, m, d] = soloFecha;
  return borde === 'inicio'
    ? new Date(Number(a), Number(m) - 1, Number(d), 0, 0, 0, 0)
    : new Date(Number(a), Number(m) - 1, Number(d), 23, 59, 59, 999);
}

@Injectable()
export class GestionService {
  constructor(private readonly prisma: PrismaService) {}

  terceros(rol?: string, q?: string) {
    const rolWhere =
      rol === 'cliente' ? { esCliente: true } : rol === 'proveedor' ? { esProveedor: true } : {};
    const termino = q?.trim();
    const where = termino
      ? {
          ...rolWhere,
          OR: [
            { nombre: { contains: termino, mode: 'insensitive' as const } },
            { documento: { contains: termino, mode: 'insensitive' as const } },
          ],
        }
      : rolWhere;
    return this.prisma.tercero.findMany({
      where,
      include: { listaPrecio: { select: { nombre: true } } },
      orderBy: { nombre: 'asc' },
      take: termino ? 10 : undefined,
    });
  }

  crearTercero(dto: CrearTerceroDto) {
    return this.prisma.tercero.create({ data: { ...dto, limiteCredito: dto.limiteCredito ?? 0 } });
  }

  /**
   * Edita un tercero existente. Sin esto, marcar como agente retenedor a un
   * cliente ya creado exigía entrar a la base a mano.
   */
  async actualizarTercero(id: string, dto: ActualizarTerceroDto) {
    const existe = await this.prisma.tercero.findUnique({ where: { id }, select: { id: true } });
    if (!existe) throw new NotFoundException('Tercero no encontrado');
    return this.prisma.tercero.update({ where: { id }, data: dto });
  }

  empleados() {
    return this.prisma.empleado.findMany({ orderBy: { nombre: 'asc' } });
  }

  crearEmpleado(dto: CrearEmpleadoDto) {
    return this.prisma.empleado.create({ data: dto });
  }

  listasPrecio() {
    return this.prisma.listaPrecio.findMany({
      include: { _count: { select: { precios: true } } },
      orderBy: { esDefault: 'desc' },
    });
  }

  preciosLista(listaId: string) {
    return this.prisma.precioProducto.findMany({
      where: { listaId },
      include: {
        producto: { select: { sku: true, nombre: true, precioVenta: true } },
        udm: { select: { codigo: true, nombre: true } },
      },
      orderBy: { producto: { nombre: 'asc' } },
    });
  }

  ordenesCompra() {
    return this.prisma.ordenCompra.findMany({
      include: { proveedor: { select: { nombre: true } }, _count: { select: { lineas: true } } },
      orderBy: { creadoEn: 'desc' },
      take: 50,
    });
  }

  /**
   * Listado de facturas para el mostrador y los reportes.
   *
   * El período es opcional y por defecto NO filtra: así el dashboard y el POS
   * siguen recibiendo lo mismo que antes (las últimas 50). El tope se limita a
   * 500 a propósito — la pantalla pagina en el cliente y una ferretería con
   * mucho movimiento pediría «el mes» sin querer traerse el año entero.
   */
  facturas(desde?: string, hasta?: string, limite?: string, q?: string) {
    const take = Math.min(Math.max(Number(limite) || 50, 1), 500);
    const rango: { gte?: Date; lte?: Date } = {};
    if (desde) rango.gte = diaLocal(desde, 'inicio');
    if (hasta) rango.lte = diaLocal(hasta, 'fin');

    /*
      Búsqueda del mostrador. Cuatro caminos, a propósito estrechos: buscar
      «FE16» y que salieran 50 facturas —porque el documento de medio mundo
      contiene un «16»— es peor que no buscar.

       · nombre del cliente
       · documento del cliente SOLO si lo tecleado son puros dígitos (una
         cédula/NIT se busca así; «FE16» no es una cédula)
       · número del documento fiscal, con los dígitos de «FE 4063»
       · producto: al mostrador el cliente llega con el taladro en la mano, no
         con el número de la factura
    */
    const texto = (q ?? '').trim();
    const esSoloDigitos = /^\d+$/.test(texto);
    const digitos = texto.replace(/\D/g, '').slice(0, 9);
    const busqueda: Prisma.FacturaWhereInput | undefined = texto
      ? {
          OR: [
            { tercero: { nombre: { contains: texto, mode: 'insensitive' } } },
            ...(esSoloDigitos ? [{ tercero: { documento: { contains: texto } } }] : []),
            ...(digitos ? [{ documentoFiscal: { numero: Number(digitos) } }] : []),
            {
              lineas: {
                some: {
                  producto: {
                    OR: [
                      { nombre: { contains: texto, mode: 'insensitive' as const } },
                      { sku: { contains: texto, mode: 'insensitive' as const } },
                    ],
                  },
                },
              },
            },
            { id: { endsWith: texto.toLowerCase() } },
          ],
        }
      : undefined;

    const filtros: Prisma.FacturaWhereInput[] = [];
    if (rango.gte || rango.lte) filtros.push({ creadoEn: rango });
    if (busqueda) filtros.push(busqueda);

    return this.prisma.factura.findMany({
      where: filtros.length ? { AND: filtros } : undefined,
      include: {
        // El documento del cliente lo pide el buscador de la pantalla: en la
        // ferretería se busca «la factura del 900.412.556» tanto como por nombre.
        tercero: { select: { nombre: true, documento: true } },
        pagos: { select: { metodo: true, monto: true } },
        documentoFiscal: {
          select: {
            estado: true,
            tipo: true,
            cufe: true,
            prefijo: true,
            numero: true,
            transmitidoEn: true,
            mensajeError: true,
          },
        },
        // Saldo real de la factura a crédito. Sin esto, «por cobrar» se
        // calcularía con el total y contaría de más lo ya abonado.
        cxc: { select: { saldo: true, fechaVencimiento: true, estado: true } },
      },
      orderBy: { creadoEn: 'desc' },
      take,
    });
  }

  turnosCaja() {
    return this.prisma.turnoCaja.findMany({
      include: {
        caja: { include: { bodega: { select: { nombre: true } } } },
        cajero: { select: { nombre: true, email: true } },
        _count: { select: { facturas: true, sangrias: true } },
      },
      orderBy: { abiertoEn: 'desc' },
    });
  }

  sangrias() {
    return this.prisma.sangria.findMany({
      include: { turnoCaja: { include: { caja: { select: { nombre: true } } } } },
      orderBy: { creadoEn: 'desc' },
    });
  }

  resoluciones() {
    return this.prisma.resolucionNumeracion.findMany({ orderBy: { prefijo: 'asc' } });
  }

  /**
   * Alta de una resolución de numeración. Sin al menos una resolución activa
   * para un tipo de documento, el sistema NO puede emitir ese documento: es de
   * lo primero que carga el operador tras instalar.
   */
  async crearResolucion(dto: CrearResolucionDto) {
    if (dto.numeroFinal < dto.numeroInicial) {
      throw new BadRequestException('El número final debe ser mayor o igual al inicial');
    }
    const actual = dto.numeroActual ?? dto.numeroInicial - 1;
    if (actual < dto.numeroInicial - 1 || actual > dto.numeroFinal) {
      throw new BadRequestException('El número actual queda fuera del rango autorizado');
    }
    const desde = new Date(dto.vigenteDesde);
    const hasta = new Date(dto.vigenteHasta);
    if (hasta <= desde) throw new BadRequestException('La vigencia final debe ser posterior a la inicial');

    // Dos resoluciones activas del mismo tipo y prefijo se pisarían al numerar.
    const choque = await this.prisma.resolucionNumeracion.findFirst({
      where: {
        tipoDocumento: dto.tipoDocumento as TipoDocumentoFiscal,
        prefijo: dto.prefijo,
        activa: true,
      },
    });
    if (choque) {
      throw new BadRequestException(
        `Ya hay una resolución activa para ${dto.tipoDocumento} con prefijo ${dto.prefijo}. Desactívala primero.`,
      );
    }

    return this.prisma.resolucionNumeracion.create({
      data: {
        tipoDocumento: dto.tipoDocumento as TipoDocumentoFiscal,
        prefijo: dto.prefijo.trim().toUpperCase(),
        resolucionDian: dto.resolucionDian.trim(),
        numeroInicial: dto.numeroInicial,
        numeroFinal: dto.numeroFinal,
        numeroActual: actual,
        vigenteDesde: desde,
        vigenteHasta: hasta,
        puntoVenta: dto.puntoVenta?.trim() || null,
        esContingencia: dto.esContingencia ?? false,
      },
    });
  }

  async actualizarResolucion(id: string, dto: ActualizarResolucionDto) {
    const res = await this.prisma.resolucionNumeracion.findUnique({ where: { id } });
    if (!res) throw new NotFoundException('Resolución no encontrada');

    // Reactivar solo si no deja dos activas del mismo tipo+prefijo.
    if (dto.activa === true && !res.activa) {
      const choque = await this.prisma.resolucionNumeracion.findFirst({
        where: { tipoDocumento: res.tipoDocumento, prefijo: res.prefijo, activa: true, id: { not: id } },
      });
      if (choque) {
        throw new BadRequestException('Ya hay otra resolución activa con ese tipo y prefijo');
      }
    }

    return this.prisma.resolucionNumeracion.update({
      where: { id },
      data: {
        ...(dto.activa !== undefined ? { activa: dto.activa } : {}),
        ...(dto.vigenteHasta ? { vigenteHasta: new Date(dto.vigenteHasta) } : {}),
      },
    });
  }

  cartera() {
    return this.prisma.cuentaPorCobrar.findMany({
      include: { tercero: { select: { nombre: true } } },
      orderBy: { fechaVencimiento: 'asc' },
    });
  }
}
