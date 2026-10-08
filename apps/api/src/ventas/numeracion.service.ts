import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma, TipoDocumentoFiscal } from '@ferreteria/db';
import { PrismaService } from '../prisma/prisma.service';

export interface NumeroAsignado {
  resolucionId: string;
  prefijo: string;
  numero: number;
  esContingencia: boolean;
}

const MAX_REINTENTOS = 5;

/**
 * Asigna el consecutivo de numeración DIAN de forma atómica.
 *
 * El número es un recurso compartido entre cajas: dos ventas simultáneas NO pueden
 * tomar el mismo. Se usa un incremento guardado (compare-and-set sobre numeroActual)
 * con reintento, coherente con el bloqueo optimista del resto del sistema.
 *
 * La factura no tiene número propio: el número fiscal vive en documento_fiscal.
 */
@Injectable()
export class NumeracionService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Reserva el siguiente número de una resolución vigente para el tipo dado.
   * Debe ejecutarse dentro de la transacción de la venta (recibe el tx client).
   */
  async siguiente(
    tipo: TipoDocumentoFiscal,
    tx: Prisma.TransactionClient,
    opts: { esContingencia?: boolean } = {},
  ): Promise<NumeroAsignado> {
    const esContingencia = opts.esContingencia ?? false;

    for (let intento = 0; intento < MAX_REINTENTOS; intento++) {
      const resolucion = await tx.resolucionNumeracion.findFirst({
        where: {
          activa: true,
          esContingencia,
          tipoDocumento: tipo,
          vigenteDesde: { lte: new Date() },
          vigenteHasta: { gte: new Date() },
        },
        orderBy: { vigenteHasta: 'desc' },
      });

      if (!resolucion) {
        throw new ConflictException(
          esContingencia
            ? 'No hay resolución de contingencia vigente configurada.'
            : `No hay resolución de numeración vigente para ${tipo}.`,
        );
      }

      const siguiente = resolucion.numeroActual + 1;
      if (siguiente > resolucion.numeroFinal) {
        throw new ConflictException(
          `La resolución ${resolucion.prefijo} agotó su rango (${resolucion.numeroFinal}). Solicite una nueva a la DIAN.`,
        );
      }

      // compare-and-set: solo avanza si nadie tomó el número entretanto.
      const res = await tx.resolucionNumeracion.updateMany({
        where: { id: resolucion.id, numeroActual: resolucion.numeroActual },
        data: { numeroActual: siguiente },
      });

      if (res.count === 1) {
        return {
          resolucionId: resolucion.id,
          prefijo: resolucion.prefijo,
          numero: siguiente,
          esContingencia,
        };
      }
      // Otra venta tomó el número: reintentar con el valor fresco.
    }

    throw new ConflictException(
      'No se pudo asignar el número de factura por concurrencia. Intente nuevamente.',
    );
  }
}
