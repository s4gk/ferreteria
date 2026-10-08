import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EstadoFactura, EstadoTurnoCaja, MetodoPago } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import {
  AbrirTurnoDto,
  ActualizarCajaDto,
  CerrarTurnoDto,
  CrearCajaDto,
  CrearSangriaDto,
} from './dto/cajas.dto';

@Injectable()
export class CajasService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Cajas con su sede (bodega) y el turno abierto actual, si lo hay.
   *
   * Por defecto solo las activas (es lo que consume la apertura de turno). La
   * pantalla de administración pide también las dadas de baja para poder
   * reactivarlas.
   */
  async listarCajas(incluirInactivas = false) {
    const cajas = await this.prisma.caja.findMany({
      where: incluirInactivas ? {} : { activa: true },
      orderBy: [{ bodega: { nombre: 'asc' } }, { nombre: 'asc' }],
      include: {
        bodega: { select: { id: true, codigo: true, nombre: true, ciudad: true } },
        turnos: {
          where: { estado: EstadoTurnoCaja.ABIERTO },
          include: { cajero: { select: { nombre: true, email: true } } },
          take: 1,
        },
        // Alimenta la vista de administración: una caja con historial o con
        // cajeros asignados no se puede tratar como si fuera nueva.
        cajeros: { select: { id: true, nombre: true, email: true } },
        _count: { select: { turnos: true } },
      },
    });
    return cajas.map((c) => {
      const { turnos, _count, ...rest } = c;
      return { ...rest, turnoAbierto: turnos[0] ?? null, totalTurnos: _count.turnos };
    });
  }

  async crearCaja(dto: CrearCajaDto) {
    const bodega = await this.prisma.bodega.findUnique({ where: { id: dto.bodegaId } });
    if (!bodega) throw new NotFoundException('Sede/bodega no encontrada');
    return this.prisma.caja.create({
      data: {
        nombre: dto.nombre,
        bodegaId: dto.bodegaId,
        fondoBase: new Decimal(dto.fondoBase ?? 0).toFixed(2),
      },
    });
  }

  /**
   * Solo administración: edita nombre, sede, base de efectivo, o da de baja la
   * caja (`activa:false`) — que es lo más cerca de "eliminar" que se puede
   * llegar sin dejar huérfanos los turnos y facturas que ya la referencian.
   *
   * Con un turno abierto no se toca nada estructural: mover la sede a mitad de
   * turno haría que las ventas siguientes descontaran de otra bodega, y darla
   * de baja dejaría a la cajera sin poder cerrar su arqueo.
   */
  /**
   * Borra una caja de verdad, y SOLO si no dejó rastro.
   *
   * «Dar de baja» y «eliminar» no son lo mismo y aquí conviven a propósito: en
   * cuanto una caja tuvo un turno, sus arqueos, sus ventas y sus sangrías
   * cuelgan de ella, y borrarla dejaría el histórico apuntando al vacío —o, peor,
   * impediría explicar de dónde salió una diferencia de caja—. Por eso el
   * borrado solo se permite cuando la caja nunca se usó: la que se creó con el
   * nombre mal escrito, la de la sede que al final no se abrió.
   *
   * Para todo lo demás está `activa: false`, que la retira de la operación y
   * conserva la historia.
   */
  async eliminarCaja(id: string) {
    const caja = await this.prisma.caja.findUnique({
      where: { id },
      include: {
        turnos: { take: 1, select: { id: true } },
        cajeros: { select: { nombre: true, email: true } },
      },
    });
    if (!caja) throw new NotFoundException('Caja no encontrada');

    if (caja.turnos.length > 0) {
      const cuantos = await this.prisma.turnoCaja.count({ where: { cajaId: id } });
      throw new BadRequestException(
        `«${caja.nombre}» ya tiene ${cuantos} turno(s) registrados: no se puede borrar sin perder ese histórico. Dala de baja y desaparecerá de la operación conservando sus arqueos.`,
      );
    }
    if (caja.cajeros.length > 0) {
      throw new BadRequestException(
        `«${caja.nombre}» está asignada a ${caja.cajeros.map((c) => c.nombre || c.email).join(', ')}. Reasígnalos en Administración › Usuarios antes de borrarla.`,
      );
    }

    await this.prisma.caja.delete({ where: { id } });
    return { ok: true, nombre: caja.nombre };
  }

  async actualizarCaja(id: string, dto: ActualizarCajaDto) {
    const caja = await this.prisma.caja.findUnique({
      where: { id },
      include: {
        turnos: { where: { estado: EstadoTurnoCaja.ABIERTO }, take: 1, select: { id: true } },
        cajeros: { select: { nombre: true, email: true } },
      },
    });
    if (!caja) throw new NotFoundException('Caja no encontrada');
    const tieneTurnoAbierto = caja.turnos.length > 0;

    if (dto.bodegaId !== undefined && dto.bodegaId !== caja.bodegaId) {
      if (tieneTurnoAbierto) {
        throw new BadRequestException(
          'La caja tiene un turno abierto: ciérralo antes de cambiarla de sede',
        );
      }
      const bodega = await this.prisma.bodega.findUnique({ where: { id: dto.bodegaId } });
      if (!bodega) throw new NotFoundException('Sede/bodega no encontrada');
    }

    if (dto.activa === false && caja.activa) {
      if (tieneTurnoAbierto) {
        throw new BadRequestException(
          'La caja tiene un turno abierto: ciérralo antes de darla de baja',
        );
      }
      // Si se desactiva con cajeros asignados, esos cajeros quedarían sin poder
      // abrir NADA (solo pueden abrir la suya) y el error saldría recién al
      // intentar vender. Mejor obligar a reasignarlos aquí.
      if (caja.cajeros.length > 0) {
        const quienes = caja.cajeros.map((c) => c.nombre || c.email).join(', ');
        throw new BadRequestException(
          `No se puede dar de baja: ${quienes} ${caja.cajeros.length === 1 ? 'tiene' : 'tienen'} esta caja asignada. Reasígnala en Administración › Usuarios.`,
        );
      }
    }

    return this.prisma.caja.update({
      where: { id },
      data: {
        ...(dto.nombre !== undefined ? { nombre: dto.nombre } : {}),
        ...(dto.bodegaId !== undefined ? { bodegaId: dto.bodegaId } : {}),
        ...(dto.activa !== undefined ? { activa: dto.activa } : {}),
        ...(dto.fondoBase !== undefined
          ? { fondoBase: new Decimal(dto.fondoBase).toFixed(2) }
          : {}),
      },
    });
  }

  /** Turno abierto del cajero actual (o null). Alimenta el gate del POS. */
  async turnoActual(usuarioId: string) {
    return this.prisma.turnoCaja.findFirst({
      where: { cajeroId: usuarioId, estado: EstadoTurnoCaja.ABIERTO },
      include: {
        caja: { include: { bodega: { select: { id: true, codigo: true, nombre: true } } } },
      },
    });
  }

  /** Caja que el cajero tiene asignada por administración (o null si no tiene). */
  async cajaAsignada(usuarioId: string) {
    const usuario = await this.prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: {
        cajaAsignada: {
          select: {
            id: true,
            nombre: true,
            fondoBase: true,
            activa: true,
            bodega: { select: { id: true, codigo: true, nombre: true } },
            turnos: { where: { estado: EstadoTurnoCaja.ABIERTO }, take: 1, select: { id: true } },
          },
        },
      },
    });
    const caja = usuario?.cajaAsignada;
    if (!caja) return null;
    const { turnos, ...rest } = caja;
    return { ...rest, ocupada: turnos.length > 0 };
  }

  async abrirTurno(dto: AbrirTurnoDto, usuarioId: string) {
    const caja = await this.prisma.caja.findUnique({ where: { id: dto.cajaId } });
    if (!caja || !caja.activa) throw new NotFoundException('Caja no encontrada o inactiva');

    // Si el cajero tiene una caja asignada, solo puede abrir ESA (control interno).
    const usuario = await this.prisma.usuario.findUnique({
      where: { id: usuarioId },
      select: { cajaAsignadaId: true },
    });
    if (usuario?.cajaAsignadaId && usuario.cajaAsignadaId !== dto.cajaId) {
      throw new ForbiddenException('Solo puedes abrir la caja que te asignó administración');
    }

    // Una caja no puede tener dos turnos abiertos a la vez.
    const turnoCaja = await this.prisma.turnoCaja.findFirst({
      where: { cajaId: dto.cajaId, estado: EstadoTurnoCaja.ABIERTO },
    });
    if (turnoCaja) throw new BadRequestException('Esta caja ya tiene un turno abierto');

    // Un cajero no puede tener otro turno abierto (en otra caja).
    const turnoCajero = await this.prisma.turnoCaja.findFirst({
      where: { cajeroId: usuarioId, estado: EstadoTurnoCaja.ABIERTO },
    });
    if (turnoCajero) throw new BadRequestException('Ya tienes un turno abierto; ciérralo primero');

    // El fondo inicial NO lo digita la cajera: se toma de la base configurada
    // por administración en la caja (control interno anti-fraude).
    const turno = await this.prisma.turnoCaja.create({
      data: {
        cajaId: dto.cajaId,
        cajeroId: usuarioId,
        fondoInicial: new Decimal(caja.fondoBase.toString()).toFixed(2),
        estado: EstadoTurnoCaja.ABIERTO,
      },
      include: {
        caja: { include: { bodega: { select: { id: true, codigo: true, nombre: true } } } },
      },
    });
    return turno;
  }

  /**
   * Movimientos de efectivo del turno. Todo lo que entra o sale del cajón tiene
   * que estar aquí: si un concepto falta, el arqueo se lo cobra a la cajera como
   * faltante (o se lo regala como sobrante).
   *
   *   teórico = fondo inicial
   *           + ventas en efectivo
   *           + recaudo de cartera en efectivo (recibos de caja)
   *           − sangrías
   *           − reembolsos de devolución en efectivo
   */
  private async movimientosEfectivo(turnoId: string, fondoInicial: Decimal) {
    const [ventas, recibos, sangrias, reembolsos] = await Promise.all([
      // Las facturas anuladas no dejan plata en el cajón.
      this.prisma.pagoLinea.aggregate({
        where: {
          metodo: MetodoPago.EFECTIVO,
          factura: { turnoCajaId: turnoId, estado: { not: EstadoFactura.ANULADA } },
        },
        _sum: { monto: true },
      }),
      this.prisma.reciboCaja.aggregate({
        where: { metodo: MetodoPago.EFECTIVO, turnoCajaId: turnoId },
        _sum: { total: true },
      }),
      this.prisma.sangria.aggregate({
        where: { turnoCajaId: turnoId },
        _sum: { monto: true },
      }),
      this.prisma.devolucion.aggregate({
        where: { turnoCajaId: turnoId, metodoReembolso: MetodoPago.EFECTIVO },
        _sum: { montoReembolso: true },
      }),
    ]);

    const ventasEfectivo = new Decimal(ventas._sum.monto?.toString() ?? 0);
    const recaudoCartera = new Decimal(recibos._sum.total?.toString() ?? 0);
    const totalSangrias = new Decimal(sangrias._sum.monto?.toString() ?? 0);
    const devoluciones = new Decimal(reembolsos._sum.montoReembolso?.toString() ?? 0);

    const teorico = fondoInicial
      .plus(ventasEfectivo)
      .plus(recaudoCartera)
      .minus(totalSangrias)
      .minus(devoluciones);

    return {
      ventasEfectivo,
      recaudoCartera,
      sangrias: totalSangrias,
      devoluciones,
      teorico,
    };
  }

  /**
   * Cierre con arqueo ciego: el cajero ingresa el efectivo contado sin ver el
   * teórico.
   */
  async cerrarTurno(id: string, dto: CerrarTurnoDto, usuarioId: string, esAdmin: boolean) {
    const turno = await this.prisma.turnoCaja.findUnique({ where: { id } });
    if (!turno) throw new NotFoundException('Turno no encontrado');
    if (turno.estado === EstadoTurnoCaja.CERRADO) {
      throw new BadRequestException('El turno ya está cerrado');
    }
    if (turno.cajeroId !== usuarioId && !esAdmin) {
      throw new ForbiddenException('Solo el cajero del turno (o un admin) puede cerrarlo');
    }

    const fondoInicial = new Decimal(turno.fondoInicial.toString());
    const mov = await this.movimientosEfectivo(id, fondoInicial);
    const contado = new Decimal(dto.totalContado);
    const diferencia = contado.minus(mov.teorico);

    const cerrado = await this.prisma.turnoCaja.update({
      where: { id },
      data: {
        estado: EstadoTurnoCaja.CERRADO,
        totalContado: contado.toFixed(2),
        totalTeorico: mov.teorico.toFixed(2),
        diferencia: diferencia.toFixed(2),
        cerradoEn: new Date(),
      },
    });
    return {
      ...cerrado,
      resumen: {
        fondoInicial: fondoInicial.toFixed(2),
        ventasEfectivo: mov.ventasEfectivo.toFixed(2),
        recaudoCartera: mov.recaudoCartera.toFixed(2),
        sangrias: mov.sangrias.toFixed(2),
        devoluciones: mov.devoluciones.toFixed(2),
        totalTeorico: mov.teorico.toFixed(2),
        totalContado: contado.toFixed(2),
        diferencia: diferencia.toFixed(2),
      },
    };
  }

  /**
   * Efectivo que el turno debería tener en el cajón AHORA (sin cerrarlo).
   * Alimenta la validación de sangrías y el panel de la cajera.
   */
  async efectivoDisponible(turnoId: string) {
    const turno = await this.prisma.turnoCaja.findUnique({ where: { id: turnoId } });
    if (!turno) throw new NotFoundException('Turno no encontrado');
    const mov = await this.movimientosEfectivo(
      turnoId,
      new Decimal(turno.fondoInicial.toString()),
    );
    return {
      turnoId,
      estado: turno.estado,
      fondoInicial: turno.fondoInicial.toString(),
      ventasEfectivo: mov.ventasEfectivo.toFixed(2),
      recaudoCartera: mov.recaudoCartera.toFixed(2),
      sangrias: mov.sangrias.toFixed(2),
      devoluciones: mov.devoluciones.toFixed(2),
      disponible: mov.teorico.toFixed(2),
    };
  }

  /**
   * Sangría: retiro de efectivo del cajón (consignación, gasto, traslado).
   * Solo el cajero del turno (o un admin) puede hacerla, el turno debe estar
   * abierto y no se puede sacar más efectivo del que hay.
   */
  async crearSangria(
    turnoId: string,
    dto: CrearSangriaDto,
    usuarioId: string,
    esAdmin: boolean,
  ) {
    const turno = await this.prisma.turnoCaja.findUnique({ where: { id: turnoId } });
    if (!turno) throw new NotFoundException('Turno no encontrado');
    if (turno.estado !== EstadoTurnoCaja.ABIERTO) {
      throw new BadRequestException('El turno está cerrado: no admite sangrías');
    }
    if (turno.cajeroId !== usuarioId && !esAdmin) {
      throw new ForbiddenException('Solo el cajero del turno (o un admin) puede hacer sangrías');
    }

    const mov = await this.movimientosEfectivo(
      turnoId,
      new Decimal(turno.fondoInicial.toString()),
    );
    const monto = new Decimal(dto.monto);
    if (monto.greaterThan(mov.teorico)) {
      throw new BadRequestException(
        `No puedes retirar ${monto.toFixed(2)}: en la caja solo hay ${mov.teorico.toFixed(2)}`,
      );
    }

    const sangria = await this.prisma.sangria.create({
      data: {
        turnoCajaId: turnoId,
        monto: monto.toFixed(2),
        categoria: dto.categoria,
        justificacion: dto.justificacion,
      },
    });
    return {
      ...sangria,
      monto: sangria.monto.toString(),
      disponibleRestante: mov.teorico.minus(monto).toFixed(2),
    };
  }

  /** Sangrías de un turno (soporte del arqueo). */
  async sangriasDeTurno(turnoId: string) {
    const sangrias = await this.prisma.sangria.findMany({
      where: { turnoCajaId: turnoId },
      orderBy: { creadoEn: 'desc' },
    });
    return sangrias.map((s) => ({ ...s, monto: s.monto.toString() }));
  }
}
