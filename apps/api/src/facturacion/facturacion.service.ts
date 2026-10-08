import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EstadoDocumentoFiscal } from '@ferreteria/db';
import {
  FACTURACION_ELECTRONICA_PORT,
  type DocumentoFeInput,
  type FacturacionElectronicaPort,
  type LineaFe,
} from '@ferreteria/shared';
import { PrismaService } from '../prisma/prisma.service';

const CONSUMIDOR_FINAL = { documento: '222222222222', nombre: 'Consumidor final' };

/**
 * Orquesta la transmisión de documentos electrónicos a la DIAN a través del
 * puerto (mock o PT real). Lee el documento del OUTBOX (documento_fiscal), arma
 * el payload y persiste el resultado (CUFE, estado, URLs).
 *
 * Resiliencia (RF-POS-07): si el PT no responde, el documento queda en CONTINGENCIA;
 * la venta ya está firme y se legaliza al restablecerse el servicio.
 */
@Injectable()
export class FacturacionService {
  private readonly logger = new Logger(FacturacionService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FACTURACION_ELECTRONICA_PORT)
    private readonly fe: FacturacionElectronicaPort,
  ) {}

  /** Transmite un documento fiscal pendiente (factura o nota crédito) y actualiza su estado. */
  async transmitir(documentoFiscalId: string) {
    const facturaInclude = {
      tercero: true,
      documentoFiscal: true,
      lineas: { include: { impuestos: true, producto: { select: { nombre: true } } } },
    } as const;
    const doc = await this.prisma.documentoFiscal.findUnique({
      where: { id: documentoFiscalId },
      include: {
        factura: { include: facturaInclude },
        devolucion: { include: { factura: { include: facturaInclude }, lineas: true } },
        devolucionProveedor: {
          include: {
            proveedor: true,
            lineas: { include: { producto: { select: { nombre: true, clasificacionIva: true } } } },
          },
        },
      },
    });
    if (!doc) throw new NotFoundException('Documento fiscal no encontrado');

    const empresa = await this.prisma.configuracionEmpresa.findFirst();
    if (!empresa) throw new NotFoundException('Configuración de empresa no encontrada');

    const receptorDe = (f: NonNullable<typeof doc.factura>) =>
      f.tercero
        ? { documento: f.tercero.documento, nombre: f.tercero.nombre, email: f.tercero.email ?? undefined }
        : f.adquirenteDocumento
          ? { documento: f.adquirenteDocumento, nombre: f.adquirenteNombre ?? 'Cliente', email: f.adquirenteEmail ?? undefined }
          : CONSUMIDOR_FINAL;

    let input: DocumentoFeInput;

    if (doc.devolucion) {
      // NOTA CRÉDITO: referencia la factura original y trae las líneas devueltas.
      const dev = doc.devolucion;
      const facturaOrigen = dev.factura;
      const lineasFactura = new Map(facturaOrigen.lineas.map((l) => [l.id, l]));
      let subtotal = 0;
      let impuestoTotal = 0;
      const lineas: LineaFe[] = dev.lineas.map((dl) => {
        const fl = lineasFactura.get(dl.facturaLineaId);
        const fraccion = fl && Number(fl.cantidadBase) > 0 ? Number(dl.cantidad) / Number(fl.cantidadBase) : 1;
        const baseLinea = fl ? Number(fl.subtotal) * fraccion : Number(dl.valor);
        const impuestosLinea = (fl?.impuestos ?? []).map((i) => ({
          tipo: 'IVA',
          tarifa: i.tarifa.toString(),
          valor: (Number(i.valor) * fraccion).toFixed(2),
        }));
        subtotal += baseLinea;
        impuestoTotal += impuestosLinea.reduce((a, i) => a + Number(i.valor), 0);
        return {
          descripcion: fl?.producto.nombre ?? 'Ítem devuelto',
          cantidad: dl.cantidad.toString(),
          precioUnitario: fl?.precioUnitario.toString() ?? '0',
          descuento: '0',
          baseGravable: baseLinea.toFixed(2),
          impuestos: impuestosLinea,
        };
      });
      const orig = facturaOrigen.documentoFiscal;
      input = {
        tipo: 'NOTA_CREDITO',
        prefijo: doc.prefijo ?? '',
        numero: doc.numero ?? 0,
        emisor: { nit: empresa.nit, razonSocial: empresa.razonSocial },
        receptor: receptorDe(facturaOrigen),
        lineas,
        subtotal: subtotal.toFixed(2),
        impuestoTotal: impuestoTotal.toFixed(2),
        total: (subtotal + impuestoTotal).toFixed(2),
        documentoReferencia: orig?.cufe
          ? { cufe: orig.cufe, prefijo: orig.prefijo ?? '', numero: orig.numero ?? 0 }
          : undefined,
        esContingencia: doc.esContingencia,
      };
    } else if (doc.devolucionProveedor) {
      // NOTA DÉBITO al proveedor: reversa de la compra por mercancía devuelta.
      const dp = doc.devolucionProveedor;
      let subtotal = 0;
      let impuestoTotal = 0;
      const lineas: LineaFe[] = dp.lineas.map((dl) => {
        const base = Number(dl.costoUnitario) * Number(dl.cantidad);
        const tarifa = this.tarifaIva(dl.producto.clasificacionIva);
        const iva = (base * tarifa) / 100;
        subtotal += base;
        impuestoTotal += iva;
        return {
          descripcion: dl.producto.nombre,
          cantidad: dl.cantidad.toString(),
          precioUnitario: dl.costoUnitario.toString(),
          descuento: '0',
          baseGravable: base.toFixed(2),
          impuestos: tarifa > 0 ? [{ tipo: 'IVA', tarifa: tarifa.toFixed(2), valor: iva.toFixed(2) }] : [],
        };
      });
      input = {
        tipo: 'NOTA_DEBITO',
        prefijo: doc.prefijo ?? '',
        numero: doc.numero ?? 0,
        emisor: { nit: empresa.nit, razonSocial: empresa.razonSocial },
        receptor: { documento: dp.proveedor.documento, nombre: dp.proveedor.nombre, email: dp.proveedor.email ?? undefined },
        lineas,
        subtotal: subtotal.toFixed(2),
        impuestoTotal: impuestoTotal.toFixed(2),
        total: (subtotal + impuestoTotal).toFixed(2),
        esContingencia: doc.esContingencia,
      };
    } else if (doc.factura) {
      const factura = doc.factura;
      const lineas: LineaFe[] = factura.lineas.map((l) => ({
        descripcion: l.producto.nombre,
        cantidad: l.cantidad.toString(),
        precioUnitario: l.precioUnitario.toString(),
        descuento: l.descuento.toString(),
        baseGravable: l.subtotal.toString(),
        impuestos: l.impuestos.map((i) => ({ tipo: 'IVA', tarifa: i.tarifa.toString(), valor: i.valor.toString() })),
      }));
      input = {
        tipo: 'FACTURA_VENTA',
        prefijo: doc.prefijo ?? '',
        numero: doc.numero ?? 0,
        emisor: { nit: empresa.nit, razonSocial: empresa.razonSocial },
        receptor: receptorDe(factura),
        lineas,
        subtotal: factura.subtotal.toString(),
        impuestoTotal: factura.impuestoTotal.toString(),
        total: factura.total.toString(),
        esContingencia: doc.esContingencia,
      };
    } else {
      throw new NotFoundException('El documento no tiene factura ni devolución asociada');
    }

    try {
      const resultado = doc.esContingencia
        ? await this.fe.legalizarContingencia(input)
        : await this.fe.emitir(input);

      const estado = this.mapearEstado(resultado.estado);
      const actualizado = await this.prisma.documentoFiscal.update({
        where: { id: doc.id },
        data: {
          estado,
          cufe: resultado.cufe,
          xmlUrl: resultado.xmlUrl,
          pdfUrl: resultado.pdfUrl,
          respuestaDian: resultado.respuestaCruda
            ? JSON.parse(JSON.stringify(resultado.respuestaCruda))
            : undefined,
          mensajeError: resultado.exito ? null : resultado.mensaje,
          transmitidoEn: new Date(),
        },
      });
      this.logger.log(
        `Documento ${doc.prefijo}-${doc.numero} → ${actualizado.estado} (CUFE ${resultado.cufe ?? 'n/a'})`,
      );
      return actualizado;
    } catch (err) {
      // PT/DIAN no disponible: contingencia, no se pierde la venta.
      const mensaje = err instanceof Error ? err.message : String(err);
      this.logger.warn(`PT no disponible para ${doc.prefijo}-${doc.numero}: ${mensaje}`);
      return this.prisma.documentoFiscal.update({
        where: { id: doc.id },
        data: { estado: EstadoDocumentoFiscal.CONTINGENCIA, esContingencia: true, mensajeError: mensaje },
      });
    }
  }

  /** Tarifa de IVA (%) según la clasificación tributaria del producto. */
  private tarifaIva(clasificacion: string | null | undefined): number {
    switch (clasificacion) {
      case 'GRAVADO_19':
        return 19;
      case 'GRAVADO_5':
        return 5;
      default:
        return 0; // EXENTO / EXCLUIDO
    }
  }

  private mapearEstado(estado: string): EstadoDocumentoFiscal {
    switch (estado) {
      case 'ACEPTADO':
        return EstadoDocumentoFiscal.ACEPTADO;
      case 'RECHAZADO':
        return EstadoDocumentoFiscal.RECHAZADO;
      case 'CONTINGENCIA':
        return EstadoDocumentoFiscal.CONTINGENCIA;
      default:
        return EstadoDocumentoFiscal.TRANSMITIDO;
    }
  }
}
