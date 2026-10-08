import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EstadoDevolucionProveedor, EstadoDocumentoFiscal, TipoDocumentoFiscal, TipoMovimiento } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { PrismaService } from '../prisma/prisma.service';
import { KardexService } from '../inventario/kardex.service';
import { NumeracionService } from '../ventas/numeracion.service';
import { FacturacionService } from '../facturacion/facturacion.service';
import { CrearDevolucionProveedorDto } from './dto/compras.dto';

/**
 * Devolución a proveedor (RF-COM-06): flujo inverso a la compra. Devuelve mercancía
 * defectuosa afectando el kardex (SALIDA, DEVOLUCION_PROVEEDOR) y emite la NOTA
 * DÉBITO electrónica correspondiente vía el outbox DIAN (mismo patrón que la venta).
 */
@Injectable()
export class DevolucionProveedorService {
  private readonly logger = new Logger(DevolucionProveedorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly kardex: KardexService,
    private readonly numeracion: NumeracionService,
    private readonly facturacion: FacturacionService,
  ) {}

  async crear(dto: CrearDevolucionProveedorDto, usuarioId?: string) {
    const proveedor = await this.prisma.tercero.findUnique({ where: { id: dto.proveedorId } });
    if (!proveedor) throw new NotFoundException('Proveedor no encontrado');
    const bodega = await this.prisma.bodega.findUnique({ where: { id: dto.bodegaId } });
    if (!bodega) throw new NotFoundException('Bodega no encontrada');

    // Preparar líneas: costo = el enviado o el costo promedio actual de la bodega.
    interface Prep { productoId: string; cantidad: Decimal; costo: Decimal }
    const preps: Prep[] = [];
    for (const l of dto.lineas) {
      const producto = await this.prisma.producto.findUnique({ where: { id: l.productoId }, select: { id: true, nombre: true } });
      if (!producto) throw new NotFoundException(`Producto ${l.productoId} no encontrado`);
      const cantidad = new Decimal(l.cantidad);
      if (cantidad.lessThanOrEqualTo(0)) throw new BadRequestException('La cantidad debe ser mayor a 0');
      let costo = l.costoUnitario != null ? new Decimal(l.costoUnitario) : null;
      if (!costo) {
        const saldo = await this.prisma.saldoInventario.findUnique({
          where: { productoId_bodegaId: { productoId: l.productoId, bodegaId: dto.bodegaId } },
        });
        costo = saldo ? new Decimal(saldo.costoPromedio.toString()) : new Decimal(0);
      }
      preps.push({ productoId: l.productoId, cantidad, costo });
    }

    const total = preps.reduce((a, p) => a.plus(p.cantidad.times(p.costo)), new Decimal(0));
    const count = await this.prisma.devolucionProveedor.count();
    const numero = `DP-${String(count + 1).padStart(5, '0')}`;

    const { devolucionId, documentoFiscalId } = await this.prisma.$transaction(async (tx) => {
      const devolucion = await tx.devolucionProveedor.create({
        data: {
          numero,
          proveedorId: dto.proveedorId,
          bodegaId: dto.bodegaId,
          ordenCompraId: dto.ordenCompraId,
          estado: EstadoDevolucionProveedor.CONFIRMADA,
          motivo: dto.motivo,
          total: total.toFixed(2),
          usuarioId,
        },
      });

      for (const p of preps) {
        // SALIDA del kardex (anti-negativo protege: 409 si no hay stock).
        const mov = await this.kardex.registrar(
          {
            productoId: p.productoId,
            bodegaId: dto.bodegaId,
            tipo: TipoMovimiento.DEVOLUCION_PROVEEDOR,
            cantidad: p.cantidad,
            costoUnitario: p.costo,
            refTipo: 'DEVOLUCION_PROVEEDOR',
            refId: devolucion.id,
            usuarioId,
          },
          tx,
        );
        await tx.devolucionProveedorLinea.create({
          data: {
            devolucionProveedorId: devolucion.id,
            productoId: p.productoId,
            cantidad: p.cantidad.toFixed(4),
            costoUnitario: p.costo.toFixed(4),
            movimientoId: mov.id,
          },
        });
      }

      // OUTBOX fiscal: NOTA DÉBITO al proveedor.
      const numeroFiscal = await this.numeracion.siguiente(TipoDocumentoFiscal.NOTA_DEBITO, tx);
      const documento = await tx.documentoFiscal.create({
        data: {
          tipo: TipoDocumentoFiscal.NOTA_DEBITO,
          estado: EstadoDocumentoFiscal.PENDIENTE_TRANSMISION,
          resolucionId: numeroFiscal.resolucionId,
          prefijo: numeroFiscal.prefijo,
          numero: numeroFiscal.numero,
          devolucionProveedorId: devolucion.id,
        },
      });

      return { devolucionId: devolucion.id, documentoFiscalId: documento.id };
    });

    // Transmisión DIAN fuera de la tx: si el PT falla queda en contingencia.
    await this.facturacion.transmitir(documentoFiscalId).catch((err) => {
      this.logger.warn(`Transmisión ND diferida (contingencia): ${err?.message ?? err}`);
    });

    return this.obtener(devolucionId);
  }

  async listar() {
    const devs = await this.prisma.devolucionProveedor.findMany({
      orderBy: { creadoEn: 'desc' },
      take: 100,
      include: {
        proveedor: { select: { nombre: true } },
        ordenCompra: { select: { numero: true } },
        documentoFiscal: { select: { prefijo: true, numero: true, estado: true } },
        _count: { select: { lineas: true } },
      },
    });
    return devs.map((d) => ({
      id: d.id,
      numero: d.numero,
      proveedor: d.proveedor.nombre,
      ordenCompra: d.ordenCompra?.numero ?? null,
      motivo: d.motivo,
      total: d.total.toString(),
      items: d._count.lineas,
      estado: d.estado,
      notaDebito: d.documentoFiscal ? `${d.documentoFiscal.prefijo}-${d.documentoFiscal.numero}` : null,
      estadoDian: d.documentoFiscal?.estado ?? null,
      creadoEn: d.creadoEn,
    }));
  }

  async obtener(id: string) {
    const d = await this.prisma.devolucionProveedor.findUnique({
      where: { id },
      include: {
        proveedor: { select: { id: true, nombre: true, documento: true } },
        lineas: { include: { producto: { select: { sku: true, nombre: true } } } },
        documentoFiscal: true,
      },
    });
    if (!d) throw new NotFoundException('Devolución a proveedor no encontrada');
    return d;
  }
}
