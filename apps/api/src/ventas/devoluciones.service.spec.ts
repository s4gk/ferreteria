import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DevolucionesService } from './devoluciones.service';

/**
 * Tests de la validación anti-sobre-devolución (RF-VEN devolución): no se puede
 * devolver más de lo vendido en una línea, ni más de lo pendiente considerando
 * devoluciones previas. Estas guardas corren ANTES de la transacción.
 *
 * También cubren la trazabilidad de lo que vuelve: de un producto con series
 * hay que decir CUÁLES trae el cliente, y de uno despachado desde varios lotes
 * hay que decir a cuál se reingresa.
 */
describe('DevolucionesService (validación)', () => {
  const SIN_TRAZA = { nombre: 'Codo PVC', manejaLote: false, manejaSerie: false };

  function svc(
    factura: unknown,
    previas: unknown[] = [],
    salidas: unknown[] = [],
    lotes: Partial<{ validarSeriesParaDevolucion: jest.Mock }> = {},
  ): DevolucionesService {
    const prisma = {
      factura: { findUnique: jest.fn(async () => factura) },
      devolucionLinea: { findMany: jest.fn(async () => previas) },
      movimientoInventario: { findMany: jest.fn(async () => salidas) },
    };
    return new DevolucionesService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      lotes as never,
    );
  }

  const factura = {
    id: 'f1',
    bodegaId: 'b1',
    cxc: null,
    lineas: [
      {
        id: 'l1',
        productoId: 'p1',
        cantidad: 5,
        cantidadBase: 5,
        subtotal: 50000,
        costoUnitario: 1000,
        impuestos: [{ valor: 9500 }],
        producto: SIN_TRAZA,
      },
    ],
  };

  /** Factura de un producto con trazabilidad unitaria (2 unidades, 2 series). */
  const facturaSeries = {
    ...factura,
    lineas: [
      {
        ...factura.lineas[0],
        cantidad: 2,
        cantidadBase: 2,
        producto: { nombre: 'Taladro', manejaLote: false, manejaSerie: true },
      },
    ],
  };

  it('factura inexistente → NotFound', async () => {
    await expect(svc(null).crear({ facturaId: 'x', lineas: [{ facturaLineaId: 'l1', cantidad: 1 }] } as never))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('devolver más de lo vendido en una línea → BadRequest', async () => {
    await expect(svc(factura).crear({ facturaId: 'f1', lineas: [{ facturaLineaId: 'l1', cantidad: 6 }] } as never))
      .rejects.toThrow(/más de lo vendido/);
  });

  it('devolver más de lo PENDIENTE (con devoluciones previas) → BadRequest', async () => {
    // ya se devolvieron 4 (base) de 5; devolver 2 más → 6 > 5 → supera lo pendiente
    await expect(
      svc(factura, [{ facturaLineaId: 'l1', cantidad: 4 }]).crear({
        facturaId: 'f1',
        lineas: [{ facturaLineaId: 'l1', cantidad: 2 }],
      } as never),
    ).rejects.toThrow(/pendiente/);
  });

  it('línea que no pertenece a la factura → BadRequest', async () => {
    await expect(svc(factura).crear({ facturaId: 'f1', lineas: [{ facturaLineaId: 'zzz', cantidad: 1 }] } as never))
      .rejects.toThrow(/no pertenece/);
  });

  it('sin líneas con cantidad > 0 → BadRequest', async () => {
    await expect(svc(factura).crear({ facturaId: 'f1', lineas: [{ facturaLineaId: 'l1', cantidad: 0 }] } as never))
      .rejects.toThrow(/al menos una línea/);
  });

  it('producto con series y sin indicar cuáles → BadRequest', async () => {
    await expect(
      svc(facturaSeries).crear({ facturaId: 'f1', lineas: [{ facturaLineaId: 'l1', cantidad: 1 }] } as never),
    ).rejects.toThrow(/series/);
  });

  it('cantidad de series distinta a la cantidad devuelta → BadRequest', async () => {
    await expect(
      svc(facturaSeries).crear({
        facturaId: 'f1',
        lineas: [{ facturaLineaId: 'l1', cantidad: 2, serieIds: ['s1'] }],
      } as never),
    ).rejects.toThrow(/las 2 series/);
  });

  it('serie válida → se valida contra la factura y se reingresa con su lote', async () => {
    const validar = jest.fn(async () => ({
      series: [{ id: 's1' }],
      origen: new Map([['s1', { bodegaId: 'b1', loteId: 'lote-9' }]]),
    }));
    const servicio = svc(facturaSeries, [], [], { validarSeriesParaDevolucion: validar });
    // Falla más adelante (no hay tx en el mock), pero la validación ya corrió
    // con los argumentos correctos: producto, factura y series.
    await expect(
      servicio.crear({
        facturaId: 'f1',
        lineas: [{ facturaLineaId: 'l1', cantidad: 1, serieIds: ['s1'] }],
      } as never),
    ).rejects.toBeDefined();
    expect(validar).toHaveBeenCalledWith('p1', 'f1', ['s1']);
  });

  it('indicar series a un producto que no las maneja → BadRequest', async () => {
    await expect(
      svc(factura).crear({
        facturaId: 'f1',
        lineas: [{ facturaLineaId: 'l1', cantidad: 1, serieIds: ['s1'] }],
      } as never),
    ).rejects.toThrow(/no maneja series/);
  });

  it('producto despachado desde varios lotes y sin indicar cuál → BadRequest', async () => {
    const facturaLotes = {
      ...factura,
      lineas: [{ ...factura.lineas[0], producto: { nombre: 'Cemento', manejaLote: true, manejaSerie: false } }],
    };
    // Dos salidas de lotes distintos y ninguna con la cantidad de la línea:
    // no hay forma de deducir a cuál vuelve.
    const salidas = [
      { productoId: 'p1', loteId: 'A', serieId: null, cantidad: -3 },
      { productoId: 'p1', loteId: 'B', serieId: null, cantidad: -2 },
    ];
    await expect(
      svc(facturaLotes, [], salidas).crear({
        facturaId: 'f1',
        lineas: [{ facturaLineaId: 'l1', cantidad: 1 }],
      } as never),
    ).rejects.toThrow(/varios lotes/);
  });

  it('lote indicado que no salió en la factura → BadRequest', async () => {
    const facturaLotes = {
      ...factura,
      lineas: [{ ...factura.lineas[0], producto: { nombre: 'Cemento', manejaLote: true, manejaSerie: false } }],
    };
    const salidas = [{ productoId: 'p1', loteId: 'A', serieId: null, cantidad: -5 }];
    await expect(
      svc(facturaLotes, [], salidas).crear({
        facturaId: 'f1',
        lineas: [{ facturaLineaId: 'l1', cantidad: 1, loteId: 'Z' }],
      } as never),
    ).rejects.toThrow(/no salió en esta factura/);
  });
});

/**
 * Devolución de una factura con retenciones. El cliente que retiene solo nos
 * pagó el NETO, así que la nota crédito no le puede devolver el bruto: eso
 * sería regalarle la retención, que está en manos de la DIAN y no nuestra.
 */
describe('DevolucionesService (retenciones)', () => {
  const SIN_TRAZA = { nombre: 'Codo PVC', manejaLote: false, manejaSerie: false };

  /**
   * Factura de 100.000 + IVA 19.000 = 119.000, con 2.500 de retefuente.
   * El cliente pagó 116.500.
   */
  function armar(o: { retencionTotal?: string; revertidaPrevia?: string } = {}) {
    const factura = {
      id: 'f1',
      bodegaId: 'b1',
      cxc: null,
      total: o.retencionTotal !== undefined ? '119000.00' : '119000.00',
      retencionTotal: o.retencionTotal ?? '2500.00',
      lineas: [
        {
          id: 'l1',
          productoId: 'p1',
          cantidad: 10,
          cantidadBase: 10,
          subtotal: 100000,
          costoUnitario: 1000,
          impuestos: [{ valor: 19000 }],
          producto: SIN_TRAZA,
        },
      ],
    };

    const escrito = { devolucion: null as Record<string, unknown> | null };
    const tx = {
      devolucion: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.devolucion = data;
          return { id: 'dev1', ...data };
        }),
      },
      documentoFiscal: { create: jest.fn(async () => ({ id: 'doc1' })) },
      cuentaPorCobrar: { update: jest.fn() },
      tercero: { update: jest.fn() },
    };

    const prisma = {
      factura: { findUnique: jest.fn(async () => factura) },
      devolucionLinea: { findMany: jest.fn(async () => []) },
      movimientoInventario: { findMany: jest.fn(async () => []) },
      devolucion: {
        aggregate: jest.fn(async () => ({
          _sum: { retencionRevertida: o.revertidaPrevia ?? '0' },
        })),
        findUnique: jest.fn(async () => ({ id: 'dev1', lineas: [], total: '0' })),
      },
      $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(tx)),
    };

    const numeracion = {
      siguiente: jest.fn(async () => ({
        resolucionId: 'r1',
        prefijo: 'NC',
        numero: 1,
        esContingencia: false,
      })),
    };
    const kardex = { registrar: jest.fn() };
    const facturacion = { transmitir: jest.fn(async () => undefined) };

    const servicio = new DevolucionesService(
      prisma as never,
      kardex as never,
      numeracion as never,
      facturacion as never,
      { marcarDisponibles: jest.fn() } as never,
    );
    // `obtener()` cierra el flujo y no es lo que se está probando.
    jest.spyOn(servicio, 'obtener').mockResolvedValue({} as never);
    return { servicio, escrito };
  }

  it('devuelve la factura entera: revierte la retención exacta y reembolsa el neto', async () => {
    const { servicio, escrito } = armar();
    await servicio.crear({
      facturaId: 'f1',
      lineas: [{ facturaLineaId: 'l1', cantidad: 10 }],
      metodoReembolso: 'TRANSFERENCIA',
    } as never);

    // La nota crédito vale el BRUTO (es lo que ve la DIAN)...
    expect(escrito.devolucion!.total).toBe('119000.00');
    // ...pero de la caja salen 116.500, que es lo que el cliente pagó.
    expect(escrito.devolucion!.retencionRevertida).toBe('2500.00');
    expect(escrito.devolucion!.montoReembolso).toBe('116500.00');
  });

  it('devolución parcial: revierte la retención a prorrata', async () => {
    const { servicio, escrito } = armar();
    // La mitad de la factura: 59.500 brutos, 1.250 de retención.
    await servicio.crear({
      facturaId: 'f1',
      lineas: [{ facturaLineaId: 'l1', cantidad: 5 }],
      metodoReembolso: 'TRANSFERENCIA',
    } as never);

    expect(escrito.devolucion!.total).toBe('59500.00');
    expect(escrito.devolucion!.retencionRevertida).toBe('1250.00');
    expect(escrito.devolucion!.montoReembolso).toBe('58250.00');
  });

  it('nunca revierte más retención de la que queda por revertir', async () => {
    // Ya se revirtieron 2.400 de los 2.500: solo quedan 100 aunque la prorrata
    // pida más. Si no, varias parciales redondeando hacia arriba terminarían
    // devolviéndole al cliente plata que la DIAN tiene.
    const { servicio, escrito } = armar({ revertidaPrevia: '2400.00' });
    await servicio.crear({
      facturaId: 'f1',
      lineas: [{ facturaLineaId: 'l1', cantidad: 10 }],
      metodoReembolso: 'TRANSFERENCIA',
    } as never);

    expect(escrito.devolucion!.retencionRevertida).toBe('100.00');
  });

  it('sin retención en la factura, el reembolso sigue siendo el bruto', async () => {
    const { servicio, escrito } = armar({ retencionTotal: '0.00' });
    await servicio.crear({
      facturaId: 'f1',
      lineas: [{ facturaLineaId: 'l1', cantidad: 10 }],
      metodoReembolso: 'TRANSFERENCIA',
    } as never);

    expect(escrito.devolucion!.retencionRevertida).toBe('0.00');
    expect(escrito.devolucion!.montoReembolso).toBe('119000.00');
  });
});

/**
 * Devolución de un KIT (RF-INV-04). El kit no tiene existencias propias: lo que
 * vuelve a la estantería son sus PIEZAS, y cuáles fueron se lee de la foto que
 * la venta guardó en `factura_linea_kit` — no del kit actual, cuya receta pudo
 * cambiar entre la venta y la devolución.
 */
describe('DevolucionesService (kits)', () => {
  const KIT = { nombre: 'Kit instalación de baño', esKit: true, manejaLote: false, manejaSerie: false };

  function armar(componentesKit: Array<Record<string, unknown>>) {
    const factura = {
      id: 'f1',
      bodegaId: 'b1',
      cxc: null,
      total: '119000.00',
      retencionTotal: '0.00',
      lineas: [
        {
          id: 'l1',
          productoId: 'kit1',
          cantidad: 4,
          cantidadBase: 4,
          subtotal: 100000,
          costoUnitario: 1000,
          impuestos: [{ valor: 19000 }],
          producto: KIT,
          componentesKit,
        },
      ],
    };

    const movimientos: Array<Record<string, unknown>> = [];
    const tx = {
      devolucion: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'dev1', ...data })) },
      documentoFiscal: { create: jest.fn(async () => ({ id: 'doc1' })) },
      cuentaPorCobrar: { update: jest.fn() },
      tercero: { update: jest.fn() },
    };
    const prisma = {
      factura: { findUnique: jest.fn(async () => factura) },
      devolucionLinea: { findMany: jest.fn(async () => []) },
      movimientoInventario: { findMany: jest.fn(async () => []) },
      devolucion: {
        aggregate: jest.fn(async () => ({ _sum: { retencionRevertida: '0' } })),
        findUnique: jest.fn(async () => ({ id: 'dev1', lineas: [], total: '0' })),
      },
      $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(tx)),
    };
    const numeracion = {
      siguiente: jest.fn(async () => ({ resolucionId: 'r1', prefijo: 'NC', numero: 1, esContingencia: false })),
    };
    const kardex = {
      registrar: jest.fn(async (m: Record<string, unknown>) => { movimientos.push(m); }),
    };
    const servicio = new DevolucionesService(
      prisma as never,
      kardex as never,
      numeracion as never,
      { transmitir: jest.fn(async () => undefined) } as never,
      { marcarDisponibles: jest.fn() } as never,
    );
    jest.spyOn(servicio, 'obtener').mockResolvedValue({} as never);
    return { servicio, movimientos };
  }

  /** 4 kits vendidos = 4 registros + 8 tubos (2 por kit). */
  const PIEZAS = [
    { productoId: 'registro', cantidadBase: '4', costoUnitario: '5000', loteId: null },
    { productoId: 'tubo', cantidadBase: '8', costoUnitario: '2000', loteId: 'lote-7' },
  ];

  it('reingresa las PIEZAS, nunca el kit', async () => {
    const { servicio, movimientos } = armar(PIEZAS);
    await servicio.crear({
      facturaId: 'f1',
      lineas: [{ facturaLineaId: 'l1', cantidad: 4 }],
      metodoReembolso: 'TRANSFERENCIA',
    } as never);

    expect(movimientos.map((m) => m.productoId)).toEqual(['registro', 'tubo']);
    expect(movimientos.some((m) => m.productoId === 'kit1')).toBe(false);
  });

  it('devuelve cada pieza a su lote de origen', async () => {
    const { servicio, movimientos } = armar(PIEZAS);
    await servicio.crear({
      facturaId: 'f1',
      lineas: [{ facturaLineaId: 'l1', cantidad: 4 }],
      metodoReembolso: 'TRANSFERENCIA',
    } as never);

    expect(movimientos.find((m) => m.productoId === 'tubo')!.loteId).toBe('lote-7');
    expect(movimientos.find((m) => m.productoId === 'registro')!.loteId).toBeUndefined();
  });

  it('devolución parcial: las piezas vuelven a prorrata', async () => {
    const { servicio, movimientos } = armar(PIEZAS);
    // 1 de los 4 kits: 1 registro y 2 tubos.
    await servicio.crear({
      facturaId: 'f1',
      lineas: [{ facturaLineaId: 'l1', cantidad: 1 }],
      metodoReembolso: 'TRANSFERENCIA',
    } as never);

    expect(String(movimientos.find((m) => m.productoId === 'registro')!.cantidad)).toBe('1');
    expect(String(movimientos.find((m) => m.productoId === 'tubo')!.cantidad)).toBe('2');
  });

  it('un kit vendido sin la foto de su receta se rechaza con un motivo claro', async () => {
    const { servicio } = armar([]);
    await expect(
      servicio.crear({
        facturaId: 'f1',
        lineas: [{ facturaLineaId: 'l1', cantidad: 1 }],
        metodoReembolso: 'TRANSFERENCIA',
      } as never),
    ).rejects.toThrow(/composición del kit/);
  });
});
