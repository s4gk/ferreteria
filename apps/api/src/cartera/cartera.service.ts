import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  EstadoCxC,
  EstadoFactura,
  EstadoTurnoCaja,
  MetodoPago,
  Prisma,
} from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { CrearReciboDto } from './dto/cartera.dto';

/** Estados de CxC que ya no admiten abonos. */
const CERRADAS: EstadoCxC[] = [EstadoCxC.PAGADA, EstadoCxC.ANULADA];

/**
 * Recaudo de cartera (RF-CLI): el cliente paga lo que debe.
 *
 * Una venta a crédito crea la CuentaPorCobrar y sube `tercero.saldoCartera`;
 * sin este módulo la cartera solo bajaba por devoluciones y el cupo de crédito
 * terminaba bloqueando a todos los clientes. Aquí se registra el pago mediante
 * un RECIBO DE CAJA (`ReciboCaja` + `Abono`, modelos que ya existían sin uso),
 * que imputa el dinero a una o varias facturas, baja el saldo de cada CxC y el
 * saldo global del tercero.
 *
 * El efectivo se liga al turno de caja abierto del usuario para que entre al
 * arqueo del cierre (si no, sería un sobrante inexplicable en el cajón).
 */
@Injectable()
export class CarteraService {
  constructor(private readonly prisma: PrismaService) {}

  /** Cuentas por cobrar con saldo, con su nº de factura y días de vencimiento. */
  async listarCxc(terceroId?: string, incluirPagadas = false) {
    const where: Prisma.CuentaPorCobrarWhereInput = {
      ...(terceroId ? { terceroId } : {}),
      ...(incluirPagadas ? {} : { estado: { notIn: CERRADAS } }),
    };
    const cxc = await this.prisma.cuentaPorCobrar.findMany({
      where,
      orderBy: { fechaVencimiento: 'asc' },
      take: 500,
      include: {
        tercero: { select: { id: true, nombre: true, documento: true } },
        factura: {
          select: {
            id: true,
            creadoEn: true,
            documentoFiscal: { select: { prefijo: true, numero: true } },
          },
        },
      },
    });
    const hoy = Date.now();
    return cxc.map((c) => ({
      id: c.id,
      facturaId: c.facturaId,
      numero: c.factura.documentoFiscal
        ? `${c.factura.documentoFiscal.prefijo}-${c.factura.documentoFiscal.numero}`
        : null,
      cliente: c.tercero.nombre,
      terceroId: c.terceroId,
      documento: c.tercero.documento,
      monto: c.monto.toString(),
      saldo: c.saldo.toString(),
      estado: c.estado,
      fechaVencimiento: c.fechaVencimiento,
      diasVencido: Math.max(
        0,
        Math.floor((hoy - c.fechaVencimiento.getTime()) / 86_400_000),
      ),
      creadoEn: c.factura.creadoEn,
    }));
  }

  /** Clientes con saldo pendiente (a quién hay que cobrarle). */
  async clientesConSaldo() {
    const terceros = await this.prisma.tercero.findMany({
      where: { esCliente: true, saldoCartera: { gt: 0 } },
      orderBy: { saldoCartera: 'desc' },
      select: {
        id: true,
        nombre: true,
        documento: true,
        telefono: true,
        saldoCartera: true,
        limiteCredito: true,
        bloqueado: true,
      },
    });
    return terceros.map((t) => ({
      ...t,
      saldoCartera: t.saldoCartera.toString(),
      limiteCredito: t.limiteCredito.toString(),
      disponible: new Decimal(t.limiteCredito.toString())
        .minus(t.saldoCartera.toString())
        .toFixed(2),
    }));
  }

  /**
   * Registra un recibo de caja e imputa el dinero a las cuentas por cobrar.
   * Modo dirigido (`abonos`) o automático FIFO por vencimiento más antiguo.
   */
  async crearRecibo(dto: CrearReciboDto, usuarioId: string) {
    const tercero = await this.prisma.tercero.findUnique({ where: { id: dto.terceroId } });
    if (!tercero) throw new NotFoundException('Cliente no encontrado');

    if (!dto.abonos?.length && dto.monto === undefined) {
      throw new BadRequestException('Indica el monto recibido o la imputación por factura');
    }

    // El efectivo debe caer en un turno de caja abierto: si no, el dinero entra
    // al cajón sin quedar en ningún arqueo (descuadre garantizado al cierre).
    let turnoCajaId: string | null = null;
    const turno = await this.prisma.turnoCaja.findFirst({
      where: { cajeroId: usuarioId, estado: EstadoTurnoCaja.ABIERTO },
      select: { id: true },
    });
    if (dto.metodo === 'EFECTIVO') {
      if (!turno) {
        throw new BadRequestException(
          'Para recibir efectivo necesitas un turno de caja abierto (el dinero debe quedar en el arqueo)',
        );
      }
      turnoCajaId = turno.id;
    } else {
      turnoCajaId = turno?.id ?? null;
    }

    // ── Imputación ──
    let imputacion: { cxcId: string; monto: Decimal }[];
    if (dto.abonos?.length) {
      imputacion = dto.abonos.map((a) => ({ cxcId: a.cxcId, monto: new Decimal(a.monto) }));
      const suma = imputacion.reduce((a, i) => a.plus(i.monto), new Decimal(0));
      if (dto.monto !== undefined && !suma.equals(new Decimal(dto.monto))) {
        throw new BadRequestException(
          `La imputación (${suma.toFixed(2)}) no cuadra con el monto recibido (${new Decimal(dto.monto).toFixed(2)})`,
        );
      }
    } else {
      imputacion = await this.imputarFifo(dto.terceroId, new Decimal(dto.monto!));
    }

    const total = imputacion.reduce((a, i) => a.plus(i.monto), new Decimal(0));
    if (total.lessThanOrEqualTo(0)) {
      throw new BadRequestException('El monto del recibo debe ser mayor que cero');
    }

    const reciboId = await this.prisma.$transaction(async (tx) => {
      const n = await tx.reciboCaja.count();
      const numero = `RC-${String(n + 1).padStart(6, '0')}`;

      for (const item of imputacion) {
        const cxc = await tx.cuentaPorCobrar.findUnique({ where: { id: item.cxcId } });
        if (!cxc) throw new NotFoundException(`Cuenta por cobrar ${item.cxcId} no encontrada`);
        if (cxc.terceroId !== dto.terceroId) {
          throw new BadRequestException('Una de las facturas no pertenece a este cliente');
        }
        if (CERRADAS.includes(cxc.estado)) {
          throw new BadRequestException(`La factura ya está ${cxc.estado.toLowerCase()}`);
        }

        // Decremento condicionado: si otro recibo concurrente ya consumió el
        // saldo, count=0 y abortamos en vez de dejar la cuenta en negativo.
        const res = await tx.cuentaPorCobrar.updateMany({
          where: { id: item.cxcId, saldo: { gte: item.monto.toFixed(2) } },
          data: { saldo: { decrement: item.monto.toFixed(2) } },
        });
        if (res.count !== 1) {
          throw new BadRequestException(
            `El abono de ${item.monto.toFixed(2)} supera el saldo pendiente de la factura`,
          );
        }

        const actualizada = await tx.cuentaPorCobrar.findUniqueOrThrow({
          where: { id: item.cxcId },
        });
        const saldoRestante = new Decimal(actualizada.saldo.toString());
        const quedaPagada = saldoRestante.lessThanOrEqualTo(0);
        await tx.cuentaPorCobrar.update({
          where: { id: item.cxcId },
          data: { estado: quedaPagada ? EstadoCxC.PAGADA : EstadoCxC.PARCIAL },
        });

        // La factura refleja el estado del cobro (CREDITO → PARCIAL → PAGADA).
        const factura = await tx.factura.findUnique({
          where: { id: actualizada.facturaId },
          select: { id: true, estado: true },
        });
        if (factura && factura.estado !== EstadoFactura.ANULADA) {
          await tx.factura.update({
            where: { id: factura.id },
            data: { estado: quedaPagada ? EstadoFactura.PAGADA : EstadoFactura.PARCIAL },
          });
        }
      }

      await tx.tercero.update({
        where: { id: dto.terceroId },
        data: { saldoCartera: { decrement: total.toFixed(2) } },
      });

      const recibo = await tx.reciboCaja.create({
        data: {
          numero,
          terceroId: dto.terceroId,
          total: total.toFixed(2),
          metodo: dto.metodo as MetodoPago,
          referencia: dto.referencia,
          turnoCajaId,
          abonos: {
            create: imputacion.map((i) => ({ cxcId: i.cxcId, monto: i.monto.toFixed(2) })),
          },
        },
      });
      return recibo.id;
    });

    return this.obtenerRecibo(reciboId);
  }

  /** Imputa un monto a las cuentas más antiguas primero (FIFO por vencimiento). */
  private async imputarFifo(terceroId: string, monto: Decimal) {
    const pendientes = await this.prisma.cuentaPorCobrar.findMany({
      where: { terceroId, estado: { notIn: CERRADAS }, saldo: { gt: 0 } },
      orderBy: { fechaVencimiento: 'asc' },
    });
    if (pendientes.length === 0) {
      throw new BadRequestException('Este cliente no tiene cartera pendiente');
    }

    const imputacion: { cxcId: string; monto: Decimal }[] = [];
    let restante = monto;
    for (const cxc of pendientes) {
      if (restante.lessThanOrEqualTo(0)) break;
      const saldo = new Decimal(cxc.saldo.toString());
      const aplica = Decimal.min(saldo, restante);
      imputacion.push({ cxcId: cxc.id, monto: aplica });
      restante = restante.minus(aplica);
    }
    if (restante.greaterThan(0)) {
      const deuda = pendientes.reduce(
        (a, c) => a.plus(new Decimal(c.saldo.toString())),
        new Decimal(0),
      );
      throw new BadRequestException(
        `El pago (${monto.toFixed(2)}) supera la deuda del cliente (${deuda.toFixed(2)})`,
      );
    }
    return imputacion;
  }

  async listarRecibos(terceroId?: string) {
    const recibos = await this.prisma.reciboCaja.findMany({
      where: terceroId ? { terceroId } : {},
      orderBy: { creadoEn: 'desc' },
      take: 200,
      include: {
        tercero: { select: { nombre: true, documento: true } },
        _count: { select: { abonos: true } },
        turnoCaja: { select: { id: true, caja: { select: { nombre: true } } } },
      },
    });
    return recibos.map((r) => ({
      id: r.id,
      numero: r.numero,
      cliente: r.tercero.nombre,
      documento: r.tercero.documento,
      total: r.total.toString(),
      metodo: r.metodo,
      referencia: r.referencia,
      facturas: r._count.abonos,
      caja: r.turnoCaja?.caja.nombre ?? null,
      creadoEn: r.creadoEn,
    }));
  }

  async obtenerRecibo(id: string) {
    const r = await this.prisma.reciboCaja.findUnique({
      where: { id },
      include: {
        tercero: { select: { id: true, nombre: true, documento: true, telefono: true, email: true } },
        turnoCaja: { select: { id: true, caja: { select: { nombre: true } } } },
        abonos: {
          include: {
            cxc: {
              select: {
                id: true,
                monto: true,
                saldo: true,
                estado: true,
                fechaVencimiento: true,
                factura: {
                  select: { documentoFiscal: { select: { prefijo: true, numero: true } } },
                },
              },
            },
          },
        },
      },
    });
    if (!r) throw new NotFoundException('Recibo no encontrado');
    return {
      id: r.id,
      numero: r.numero,
      total: r.total.toString(),
      metodo: r.metodo,
      referencia: r.referencia,
      creadoEn: r.creadoEn,
      cliente: r.tercero,
      caja: r.turnoCaja?.caja.nombre ?? null,
      abonos: r.abonos.map((a) => ({
        id: a.id,
        cxcId: a.cxcId,
        monto: a.monto.toString(),
        numero: a.cxc.factura.documentoFiscal
          ? `${a.cxc.factura.documentoFiscal.prefijo}-${a.cxc.factura.documentoFiscal.numero}`
          : null,
        montoFactura: a.cxc.monto.toString(),
        saldoRestante: a.cxc.saldo.toString(),
        estado: a.cxc.estado,
        fechaVencimiento: a.cxc.fechaVencimiento,
      })),
    };
  }

  /**
   * `tercero.saldoCartera` es un campo derivado (la suma de los saldos de sus
   * cuentas por cobrar) que se mantiene a mano en cada venta, abono y devolución.
   * De él depende el CUPO DE CRÉDITO: si se desincroniza, el sistema bloquea a
   * clientes que no deben nada o deja vender a quien ya se pasó del cupo.
   *
   * Esto recalcula y compara. Con `corregir` deja el campo igual a la suma real.
   */
  async verificarSaldos(corregir = false) {
    const reales = await this.prisma.cuentaPorCobrar.groupBy({
      by: ['terceroId'],
      where: { estado: { notIn: CERRADAS } },
      _sum: { saldo: true },
    });
    const mapa = new Map(reales.map((r) => [r.terceroId, new Decimal(r._sum.saldo?.toString() ?? 0)]));

    const terceros = await this.prisma.tercero.findMany({
      where: { OR: [{ esCliente: true }, { saldoCartera: { not: 0 } }] },
      select: { id: true, nombre: true, documento: true, saldoCartera: true },
    });

    const diferencias = [];
    for (const t of terceros) {
      const real = mapa.get(t.id) ?? new Decimal(0);
      const guardado = new Decimal(t.saldoCartera.toString());
      if (!real.equals(guardado)) {
        diferencias.push({
          terceroId: t.id,
          nombre: t.nombre,
          documento: t.documento,
          registrado: guardado.toFixed(2),
          real: real.toFixed(2),
          diferencia: guardado.minus(real).toFixed(2),
        });
      }
    }

    if (corregir && diferencias.length > 0) {
      await this.prisma.$transaction(
        diferencias.map((d) =>
          this.prisma.tercero.update({
            where: { id: d.terceroId },
            data: { saldoCartera: d.real },
          }),
        ),
      );
    }

    return {
      ok: diferencias.length === 0,
      revisados: terceros.length,
      descuadrados: diferencias.length,
      corregidos: corregir ? diferencias.length : 0,
      diferencias,
    };
  }

  /** Estado de cuenta de un cliente: lo que debe y lo que ha pagado. */
  async estadoCuenta(terceroId: string) {
    const tercero = await this.prisma.tercero.findUnique({
      where: { id: terceroId },
      select: {
        id: true,
        nombre: true,
        documento: true,
        telefono: true,
        email: true,
        saldoCartera: true,
        limiteCredito: true,
        bloqueado: true,
      },
    });
    if (!tercero) throw new NotFoundException('Cliente no encontrado');

    const [cuentas, recibos] = await Promise.all([
      this.listarCxc(terceroId, true),
      this.listarRecibos(terceroId),
    ]);
    const pendiente = cuentas.reduce((a, c) => a.plus(new Decimal(c.saldo)), new Decimal(0));
    const vencido = cuentas
      .filter((c) => c.diasVencido > 0)
      .reduce((a, c) => a.plus(new Decimal(c.saldo)), new Decimal(0));

    return {
      cliente: {
        ...tercero,
        saldoCartera: tercero.saldoCartera.toString(),
        limiteCredito: tercero.limiteCredito.toString(),
        disponible: new Decimal(tercero.limiteCredito.toString())
          .minus(tercero.saldoCartera.toString())
          .toFixed(2),
      },
      resumen: {
        pendiente: pendiente.toFixed(2),
        vencido: vencido.toFixed(2),
        cuentas: cuentas.filter((c) => Number(c.saldo) > 0).length,
      },
      cuentas,
      recibos,
    };
  }
}
