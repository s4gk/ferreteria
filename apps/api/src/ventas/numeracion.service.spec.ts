import { ConflictException } from '@nestjs/common';
import { TipoDocumentoFiscal } from '@ferreteria/db';
import { NumeracionService } from './numeracion.service';

/**
 * Tests de numeración DIAN: asignación atómica del consecutivo con compare-and-set
 * y reintento ante concurrencia (dos cajas no toman el mismo número).
 */
describe('NumeracionService', () => {
  function fakeTx(estado: {
    resolucion: { id: string; prefijo: string; numeroActual: number; numeroFinal: number } | null;
    conflictosRestantes?: number;
  }) {
    return {
      resolucionNumeracion: {
        findFirst: jest.fn(async () =>
          estado.resolucion
            ? {
                ...estado.resolucion,
                esContingencia: false,
                tipoDocumento: TipoDocumentoFiscal.FACTURA_VENTA,
              }
            : null,
        ),
        updateMany: jest.fn(async ({ data }: { data: { numeroActual: number } }) => {
          if ((estado.conflictosRestantes ?? 0) > 0) {
            estado.conflictosRestantes!--;
            estado.resolucion!.numeroActual++; // otra venta avanzó el número
            return { count: 0 };
          }
          estado.resolucion!.numeroActual = data.numeroActual;
          return { count: 1 };
        }),
      },
    } as never;
  }

  const service = new NumeracionService({} as never);

  it('asigna el siguiente número (numeroActual + 1)', async () => {
    const tx = fakeTx({ resolucion: { id: 'r1', prefijo: 'FE', numeroActual: 3021, numeroFinal: 5000 } });
    const n = await service.siguiente(TipoDocumentoFiscal.FACTURA_VENTA, tx);
    expect(n).toMatchObject({ resolucionId: 'r1', prefijo: 'FE', numero: 3022, esContingencia: false });
  });

  it('reintenta ante conflicto de concurrencia y termina asignando', async () => {
    const tx = fakeTx({
      resolucion: { id: 'r1', prefijo: 'FE', numeroActual: 100, numeroFinal: 5000 },
      conflictosRestantes: 2,
    });
    const n = await service.siguiente(TipoDocumentoFiscal.FACTURA_VENTA, tx);
    // tras 2 conflictos (cada uno +1), el actual quedó en 102 → asigna 103
    expect(n.numero).toBe(103);
  });

  it('lanza si no hay resolución vigente', async () => {
    const tx = fakeTx({ resolucion: null });
    await expect(service.siguiente(TipoDocumentoFiscal.FACTURA_VENTA, tx)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('lanza si la resolución agotó su rango', async () => {
    const tx = fakeTx({ resolucion: { id: 'r1', prefijo: 'FE', numeroActual: 5000, numeroFinal: 5000 } });
    await expect(service.siguiente(TipoDocumentoFiscal.FACTURA_VENTA, tx)).rejects.toThrow(/agotó su rango/);
  });
});
