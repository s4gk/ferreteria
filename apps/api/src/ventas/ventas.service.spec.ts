import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ClasificacionIva, TipoPromocion } from '@ferreteria/db';
import Decimal from 'decimal.js';
import { VentasService } from './ventas.service';
import { ImpuestosService } from './impuestos.service';
import { NumeracionService } from './numeracion.service';
import { RetencionesService } from './retenciones.service';
import { PromocionesService } from '../promociones/promociones.service';

/**
 * Tests del NÚCLEO del negocio: la venta de mostrador (RF-POS).
 *
 * Cubre lo que mueve plata: liquidación de totales e IVA, resolución de precio
 * (lista del cliente vs. precio base), descuentos manual + promoción, cupo de
 * crédito (RF-CLI-02), pago insuficiente, derivación de la sede desde el turno
 * de caja (control anti-fraude multi-sede) y la resiliencia de la transmisión
 * DIAN (RF-POS-07: si el PT falla, la venta NO se cae).
 */
describe('VentasService', () => {
  const IVA19 = { id: 'imp-iva19', tipo: 'IVA', tarifa: '0.19', activo: true };

  interface Opciones {
    producto?: Partial<{
      id: string;
      nombre: string;
      activo: boolean;
      categoriaId: string | null;
      clasificacionIva: ClasificacionIva;
      ivaImpuestoId: string | null;
      incAplica: boolean;
      incImpuestoId: string | null;
      precioVenta: string;
      esServicio: boolean;
      manejaLote: boolean;
      manejaSerie: boolean;
    }>;
    /** Orden de taller que se está cobrando (null = no existe). */
    ordenServicio?: Record<string, unknown> | null;
    /** Repuestos que la orden ya consumió del inventario. */
    materialesServicio?: Array<{ productoId: string; cantidad: string; costoUnitario: string }>;
    /** factor de la UDM vendida respecto de la base (1 = misma unidad) */
    factorUdm?: string;
    /** precio en la lista del cliente; null = no hay fila → cae al precio base */
    precioLista?: string | null;
    tercero?: Record<string, unknown> | null;
    turno?: Record<string, unknown> | null;
    promos?: Array<Record<string, unknown>>;
    costoPromedio?: string;
    /** devoluciones ya registradas contra las líneas de la factura (UDM base) */
    devolucionesPrevias?: Array<{ facturaLineaId: string; cantidad: string }>;
    /** hace fallar la transmisión DIAN */
    dianFalla?: boolean;
    /** hace fallar el kardex (sin stock) */
    kardexFalla?: Error;
    /** paso de redondeo COP configurado en la empresa (0 = sin redondeo) */
    redondeoCop?: number;
    /** false = el UPDATE atómico del cupo no actualiza fila (cupo insuficiente) */
    cupoAlcanza?: boolean;
    /** conceptos de retención ACTIVOS en el catálogo (vacío = nadie retiene) */
    conceptosRetencion?: Array<Record<string, unknown>>;
    /** UVT del año en curso; null = no cargado */
    uvt?: string | null;
  }

  function armar(o: Opciones = {}) {
    const producto = {
      id: 'p1',
      nombre: 'Cemento gris 50kg',
      activo: true,
      categoriaId: 'cat1',
      clasificacionIva: ClasificacionIva.GRAVADO_19,
      ivaImpuestoId: null,
      incAplica: false,
      incImpuestoId: null,
      precioVenta: '10000',
      esServicio: false,
      manejaLote: false,
      manejaSerie: false,
      ...o.producto,
    };

    const escrito = {
      factura: null as Record<string, unknown> | null,
      lineas: [] as Record<string, unknown>[],
      pagos: [] as Record<string, unknown>[],
      cxc: null as Record<string, unknown> | null,
      documento: null as Record<string, unknown> | null,
      carteraIncremento: null as unknown,
      kardex: [] as Record<string, unknown>[],
      cotizacionActualizada: null as unknown,
      pedidoActualizado: null as unknown,
      servicioActualizado: null as unknown,
    };

    const tx = {
      resolucionNumeracion: {
        findFirst: jest.fn(async () => ({
          id: 'res1',
          prefijo: 'FE',
          numeroActual: 10,
          numeroFinal: 100000,
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      factura: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.factura = { id: 'f1', ...data };
          return escrito.factura;
        }),
      },
      facturaLinea: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.lineas.push(data);
          return data;
        }),
      },
      pagoLinea: {
        createMany: jest.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
          escrito.pagos.push(...data);
          return { count: data.length };
        }),
      },
      cuentaPorCobrar: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.cxc = data;
          return data;
        }),
      },
      tercero: {
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.carteraIncremento = data.saldoCartera;
          return data;
        }),
      },
      // El cupo se exige de forma atómica con un UPDATE condicional; el mock
      // devuelve 1 fila (cabe) salvo que el caso de prueba diga lo contrario.
      $executeRaw: jest.fn(async (_s: unknown, ...vals: unknown[]) => {
        escrito.carteraIncremento = vals[0];
        return o.cupoAlcanza === false ? 0 : 1;
      }),
      documentoFiscal: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          escrito.documento = { id: 'doc1', ...data };
          return escrito.documento;
        }),
      },
      cotizacion: {
        update: jest.fn(async ({ data }: { data: unknown }) => {
          escrito.cotizacionActualizada = data;
          return data;
        }),
      },
      pedido: {
        update: jest.fn(async ({ data }: { data: unknown }) => {
          escrito.pedidoActualizado = data;
          return data;
        }),
      },
      ordenServicio: {
        update: jest.fn(async ({ data }: { data: unknown }) => {
          escrito.servicioActualizado = data;
          return data;
        }),
      },
    };

    const prisma = {
      $transaction: jest.fn(async (cb: (c: unknown) => Promise<unknown>) => cb(tx)),
      turnoCaja: { findUnique: jest.fn(async () => o.turno ?? null) },
      bodega: { findUnique: jest.fn(async () => ({ id: 'b1', nombre: 'Yopal' })) },
      cotizacion: { findUnique: jest.fn(async () => null) },
      pedido: { findUnique: jest.fn(async () => null) },
      ordenServicio: { findUnique: jest.fn(async () => o.ordenServicio ?? null) },
      ordenServicioMaterial: { findMany: jest.fn(async () => o.materialesServicio ?? []) },
      // Trazabilidad de lo entregado, que obtener() adjunta a cada línea.
      movimientoInventario: { findMany: jest.fn(async () => []) },
      // Devoluciones previas por línea: obtener() las expone como `yaDevuelto`.
      devolucionLinea: { findMany: jest.fn(async () => o.devolucionesPrevias ?? []) },
      tercero: { findUnique: jest.fn(async () => o.tercero ?? null) },
      producto: { findUnique: jest.fn(async () => producto) },
      productoUdm: {
        findUnique: jest.fn(async () => ({ factor: o.factorUdm ?? '1' })),
      },
      precioProducto: {
        findUnique: jest.fn(async () =>
          o.precioLista != null ? { precio: o.precioLista } : null,
        ),
      },
      listaPrecio: { findFirst: jest.fn(async () => ({ id: 'lista-default' })) },
      saldoInventario: {
        findUnique: jest.fn(async () => ({ costoPromedio: o.costoPromedio ?? '6000' })),
      },
      promocion: { findMany: jest.fn(async () => o.promos ?? []) },
      // Redondeo COP: por defecto apagado en los tests para que los totales se
      // comparen exactos; los casos que lo prueban pasan `redondeoCop`.
      configuracionEmpresa: {
        findFirst: jest.fn(async () => ({ redondeoCop: o.redondeoCop ?? 0 })),
      },
      impuesto: {
        findUnique: jest.fn(async () => IVA19),
        findFirst: jest.fn(async ({ where }: { where: { tarifa: unknown } }) =>
          new Decimal(String(where.tarifa)).equals('0.19') ? IVA19 : null,
        ),
      },
      // Retenciones: por defecto NO hay conceptos, así que ninguna venta retiene
      // y los totales de los demás casos se comparan exactos.
      conceptoRetencion: { findMany: jest.fn(async () => o.conceptosRetencion ?? []) },
      uvt: {
        findUnique: jest.fn(async () => (o.uvt != null ? { anio: 2026, valor: o.uvt } : null)),
      },
      // obtener() al final de crear()
      factura_findUnique: null,
    } as Record<string, unknown>;

    (prisma.factura as Record<string, unknown>) = {
      // obtener() lee `producto` de cada línea (para saber si es un kit, que no
      // se puede devolver); el include real lo trae, así que el mock también.
      findUnique: jest.fn(async () => ({
        id: 'f1',
        ...escrito.factura,
        lineas: escrito.lineas.map((l, i) => ({ id: `fl${i + 1}`, ...l, producto })),
      })),
    };

    const kardex = {
      registrar: jest.fn(async (mov: Record<string, unknown>) => {
        if (o.kardexFalla) throw o.kardexFalla;
        escrito.kardex.push(mov);
        return { id: 'mov1' };
      }),
    };
    const facturacion = {
      transmitir: jest.fn(async () => {
        if (o.dianFalla) throw new Error('PT no disponible');
        return { estado: 'ACEPTADO' };
      }),
    };
    const notificaciones = { enviar: jest.fn() };
    // Los productos de estas pruebas no manejan lote ni serie, así que la
    // trazabilidad no debería consultarse; si algún caso la toca, el espía lo
    // deja ver en vez de fallar con un TypeError opaco.
    const lotes = {
      verificarSaldoLote: jest.fn(),
      lotesDisponibles: jest.fn(async (): Promise<Array<{ id: string; disponible: number }>> => []),
      validarSeriesParaVenta: jest.fn(),
      marcarVendidas: jest.fn(),
    };

    const servicio = new VentasService(
      prisma as never,
      kardex as never,
      new ImpuestosService(prisma as never),
      new NumeracionService(prisma as never),
      facturacion as never,
      notificaciones as never,
      new PromocionesService(prisma as never),
      lotes as never,
      new RetencionesService(prisma as never),
    );

    return { servicio, prisma, tx, kardex, facturacion, escrito, lotes };
  }

  const lineaBase = { productoId: 'p1', udmId: 'u1', cantidad: 2 };
  /** Cliente con cupo ilimitado, para probar rutas de cálculo sin exigir pago. */
  const CLIENTE = { id: 't1', listaPrecioId: null, bloqueado: false, limiteCredito: '0', saldoCartera: '0' };

  // ── Liquidación de totales e IVA ──────────────────────────────────────────

  it('liquida subtotal, IVA 19% y total de una venta de contado', async () => {
    const { servicio, escrito } = armar();
    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
    } as never);

    expect(escrito.factura!.subtotal).toBe('20000.00');
    expect(escrito.factura!.impuestoTotal).toBe('3800.00');
    expect(escrito.factura!.total).toBe('23800.00');
    expect(escrito.factura!.estado).toBe('PAGADA');
  });

  it('no cobra IVA a un producto EXCLUIDO', async () => {
    const { servicio, escrito } = armar({
      producto: { clasificacionIva: ClasificacionIva.EXCLUIDO },
    });
    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 20000 }],
    } as never);

    expect(escrito.factura!.impuestoTotal).toBe('0.00');
    expect(escrito.factura!.total).toBe('20000.00');
  });

  it('la suma del IVA de las líneas cuadra con el impuestoTotal de la factura (validación DIAN)', async () => {
    // Precio que produce fracciones de centavo en el IVA por línea.
    const { servicio, escrito } = armar({ tercero: CLIENTE });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [
        { productoId: 'p1', udmId: 'u1', cantidad: 3, precioUnitario: 3333.33 },
        { productoId: 'p1', udmId: 'u1', cantidad: 7, precioUnitario: 1777.77 },
        { productoId: 'p1', udmId: 'u1', cantidad: 1, precioUnitario: 999.99 },
      ],
      esCredito: true,
    } as never);

    const sumaLineas = escrito.lineas.reduce((acc, l) => {
      const imps = (l.impuestos as { create: { valor: string }[] }).create;
      return acc.plus(imps.reduce((a, i) => a.plus(i.valor), new Decimal(0)));
    }, new Decimal(0));

    // DIAN rechaza el documento si el total de impuestos no es la suma de las líneas.
    expect(sumaLineas.toFixed(2)).toBe(escrito.factura!.impuestoTotal);
  });

  it('el subtotal de la factura es la suma exacta de los subtotales de línea', async () => {
    const { servicio, escrito } = armar({ tercero: CLIENTE });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [
        { productoId: 'p1', udmId: 'u1', cantidad: 3, precioUnitario: 3333.33 },
        { productoId: 'p1', udmId: 'u1', cantidad: 7, precioUnitario: 1777.77 },
      ],
      esCredito: true,
    } as never);

    const suma = escrito.lineas.reduce((a, l) => a.plus(String(l.subtotal)), new Decimal(0));
    expect(suma.toFixed(2)).toBe(escrito.factura!.subtotal);
  });

  // ── Precio autoritativo (el backend manda, no el POS) ─────────────────────

  it('usa el precio de la lista del cliente cuando el POS no envía precio', async () => {
    const { servicio, escrito } = armar({
      tercero: { id: 't1', listaPrecioId: 'mayorista', bloqueado: false, limiteCredito: '0', saldoCartera: '0' },
      precioLista: '8500',
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [lineaBase],
      pagos: [{ metodo: 'EFECTIVO', monto: 20230 }],
    } as never);

    expect(escrito.lineas[0]!.precioUnitario).toBe('8500.00');
    expect(escrito.factura!.subtotal).toBe('17000.00');
  });

  it('cae al precio base escalado por el factor de la UDM si no hay fila en la lista', async () => {
    // producto a 10.000 la unidad base, vendido en caja de 12 → 120.000
    const { servicio, escrito } = armar({ precioLista: null, factorUdm: '12', tercero: CLIENTE });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ productoId: 'p1', udmId: 'u-caja', cantidad: 1 }],
      esCredito: true,
    } as never);

    expect(escrito.lineas[0]!.precioUnitario).toBe('120000.00');
    // y el kardex se descuenta en UDM base: 1 caja = 12 unidades
    expect(new Decimal(String(escrito.kardex[0]!.cantidad)).toNumber()).toBe(12);
  });

  // ── Descuentos y promociones ──────────────────────────────────────────────

  it('rechaza un descuento manual mayor al valor de la línea', async () => {
    const { servicio } = armar({ tercero: CLIENTE });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
      terceroId: 't1',
        lineas: [{ ...lineaBase, precioUnitario: 10000, descuento: 25000 }],
        esCredito: true,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('aplica la promoción de VOLUMEN aunque el POS no la envíe (precio autoritativo)', async () => {
    const promo = {
      id: 'promo1',
      nombre: '10% desde 5 unidades',
      tipo: TipoPromocion.VOLUMEN,
      porcentaje: '10',
      cantidadMinima: '5',
      cantidadPaga: null,
      productos: [],
    };
    const { servicio, escrito } = armar({ promos: [promo], tercero: CLIENTE });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ productoId: 'p1', udmId: 'u1', cantidad: 6, precioUnitario: 10000 }],
      esCredito: true,
    } as never);

    // bruto 60.000 − 10% = 54.000 de base gravable
    expect(escrito.factura!.descuentoTotal).toBe('6000.00');
    expect(escrito.factura!.subtotal).toBe('54000.00');
    expect(escrito.factura!.impuestoTotal).toBe('10260.00'); // IVA sobre el neto
  });

  it('no aplica PRONTO_PAGO en una venta a crédito', async () => {
    const promo = {
      id: 'promo2',
      nombre: '5% pronto pago',
      tipo: TipoPromocion.PRONTO_PAGO,
      porcentaje: '5',
      cantidadMinima: null,
      cantidadPaga: null,
      productos: [],
    };
    const { servicio, escrito } = armar({
      promos: [promo],
      tercero: { id: 't1', listaPrecioId: null, bloqueado: false, limiteCredito: '0', saldoCartera: '0' },
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      esCredito: true,
    } as never);

    expect(escrito.factura!.descuentoTotal).toBe('0.00');
  });

  it('el descuento total nunca excede el valor bruto (manual + promoción)', async () => {
    const promo = {
      id: 'promo3',
      nombre: '90%',
      tipo: TipoPromocion.DESCUENTO,
      porcentaje: '90',
      cantidadMinima: null,
      cantidadPaga: null,
      productos: [],
    };
    const { servicio, escrito } = armar({ promos: [promo], tercero: CLIENTE });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000, descuento: 5000 }],
      esCredito: true,
    } as never);

    expect(new Decimal(String(escrito.factura!.descuentoTotal)).lte(20000)).toBe(true);
    expect(new Decimal(String(escrito.factura!.subtotal)).gte(0)).toBe(true);
  });

  // ── Pago y crédito (RF-CLI-02) ────────────────────────────────────────────

  it('rechaza la venta de contado con pago insuficiente', async () => {
    const { servicio } = armar();
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        pagos: [{ metodo: 'EFECTIVO', monto: 1000 }],
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('no permite crédito a consumidor final (sin tercero)', async () => {
    const { servicio } = armar();
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        esCredito: true,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('bloquea el crédito a un cliente marcado como bloqueado', async () => {
    const { servicio } = armar({
      tercero: { id: 't1', listaPrecioId: null, bloqueado: true, limiteCredito: '1000000', saldoCartera: '0' },
    });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        terceroId: 't1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        esCredito: true,
      } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rechaza el crédito que supera el cupo disponible', async () => {
    const { servicio } = armar({
      tercero: { id: 't1', listaPrecioId: null, bloqueado: false, limiteCredito: '25000', saldoCartera: '20000' },
    });
    // total 23.800; usado 20.000; cupo 25.000 → excede
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        terceroId: 't1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        esCredito: true,
      } as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('crea la cuenta por cobrar y suma a la cartera del cliente', async () => {
    const { servicio, escrito } = armar({
      tercero: { id: 't1', listaPrecioId: null, bloqueado: false, limiteCredito: '0', saldoCartera: '0' },
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      esCredito: true,
      diasCredito: 15,
    } as never);

    expect(escrito.cxc!.monto).toBe('23800.00');
    expect(escrito.cxc!.saldo).toBe('23800.00');
    expect(escrito.factura!.estado).toBe('CREDITO');
    expect(escrito.carteraIncremento).toBeDefined();
  });

  it('marca PARCIAL cuando hay abono y el resto queda a crédito', async () => {
    const { servicio, escrito } = armar({
      tercero: { id: 't1', listaPrecioId: null, bloqueado: false, limiteCredito: '0', saldoCartera: '0' },
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 10000 }],
      esCredito: true,
    } as never);

    expect(escrito.factura!.estado).toBe('PARCIAL');
    expect(escrito.cxc!.saldo).toBe('13800.00');
  });

  // ── Retenciones del comprador (la factura no cambia, la cartera sí) ───────

  const RETEFUENTE = {
    id: 'c1',
    tipo: 'RETEFUENTE',
    nombre: 'Compras generales',
    tarifa: '0.0250',
    baseUvt: '0',
    activo: true,
  };
  const CONSTRUCTORA = {
    id: 't1',
    listaPrecioId: null,
    bloqueado: false,
    limiteCredito: '0',
    saldoCartera: '0',
    agenteRetenedor: true,
  };

  it('la retención baja lo que el cliente debe, NO el total de la factura', async () => {
    const { servicio, escrito } = armar({
      tercero: CONSTRUCTORA,
      conceptosRetencion: [RETEFUENTE],
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      esCredito: true,
    } as never);

    // Subtotal 20.000 + IVA 3.800 = 23.800; retefuente 2,5 % de 20.000 = 500.
    expect(escrito.factura!.total).toBe('23800.00');
    expect(escrito.factura!.impuestoTotal).toBe('3800.00');
    expect(escrito.factura!.retencionTotal).toBe('500.00');
    // Lo que se le cobra es el NETO: antes la CxC nacía con los 23.800 y esos
    // 500 se quedaban cobrándose solos para siempre.
    expect(escrito.cxc!.saldo).toBe('23300.00');
  });

  it('el cliente que retiene paga el neto de contado sin quedar "pago insuficiente"', async () => {
    const { servicio, escrito } = armar({
      tercero: CONSTRUCTORA,
      conceptosRetencion: [RETEFUENTE],
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      pagos: [{ metodo: 'TRANSFERENCIA', monto: 23300 }],
    } as never);

    expect(escrito.factura!.estado).toBe('PAGADA');
    expect(escrito.cxc).toBeNull();
  });

  it('guarda la retención con su base y su tarifa del día (sostiene el certificado)', async () => {
    const { servicio, escrito } = armar({
      tercero: CONSTRUCTORA,
      conceptosRetencion: [RETEFUENTE],
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      esCredito: true,
    } as never);

    const guardadas = (escrito.factura as { retenciones: { create: Record<string, unknown>[] } })
      .retenciones.create;
    expect(guardadas).toEqual([
      { conceptoId: 'c1', base: '20000.00', tarifa: '0.0250', valor: '500.00' },
    ]);
  });

  it('no retiene a un cliente sin la marca, aunque el catálogo tenga conceptos', async () => {
    const { servicio, escrito } = armar({
      tercero: { ...CONSTRUCTORA, agenteRetenedor: false },
      conceptosRetencion: [RETEFUENTE],
    });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      esCredito: true,
    } as never);

    expect(escrito.factura!.retencionTotal).toBe('0.00');
    expect(escrito.cxc!.saldo).toBe('23800.00');
  });

  it('rechaza la venta si las tarifas mal puestas se comen el total', async () => {
    const { servicio, escrito } = armar({
      tercero: CONSTRUCTORA,
      // 2,5 escrito como fracción en vez de 0,025: retendría el 250 %.
      conceptosRetencion: [{ ...RETEFUENTE, tarifa: '2.5000' }],
    });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        terceroId: 't1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        esCredito: true,
      } as never),
    ).rejects.toThrow(/retenciones/i);
    expect(escrito.factura).toBeNull();
  });

  // ── Multi-sede: la bodega se deriva del turno (anti-fraude) ────────────────

  it('DERIVA la bodega del turno de caja e ignora la que envía el cliente', async () => {
    const { servicio, escrito } = armar({
      turno: { id: 'tc1', estado: 'ABIERTO', caja: { bodegaId: 'bodega-real' } },
    });
    await servicio.crear({
      bodegaId: 'bodega-manipulada',
      turnoCajaId: 'tc1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
    } as never);

    expect(escrito.factura!.bodegaId).toBe('bodega-real');
    expect(escrito.kardex[0]!.bodegaId).toBe('bodega-real');
  });

  it('rechaza vender contra un turno de caja cerrado', async () => {
    const { servicio } = armar({
      turno: { id: 'tc1', estado: 'CERRADO', caja: { bodegaId: 'b1' } },
    });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        turnoCajaId: 'tc1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechaza el turno inexistente', async () => {
    const { servicio } = armar({ turno: null });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        turnoCajaId: 'no-existe',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  // ── Integridad de stock y producto ────────────────────────────────────────

  it('no vende un producto inactivo', async () => {
    const { servicio } = armar({ producto: { activo: false }, tercero: CLIENTE });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
      terceroId: 't1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        esCredito: true,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('propaga el fallo del kardex (sin stock) y NO deja factura a medias', async () => {
    const { servicio, escrito } = armar({ kardexFalla: new Error('Stock insuficiente') });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
      } as never),
    ).rejects.toThrow('Stock insuficiente');
    // El documento fiscal nunca llegó a crearse: la tx aborta antes.
    expect(escrito.documento).toBeNull();
  });

  it('toma el costo promedio de la bodega como snapshot de margen', async () => {
    const { servicio, escrito } = armar({ costoPromedio: '7250.5', tercero: CLIENTE });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      esCredito: true,
    } as never);
    expect(escrito.lineas[0]!.costoUnitario).toBe('7250.5000');
  });

  // ── Resiliencia DIAN (RF-POS-07) ──────────────────────────────────────────

  it('la venta queda firme aunque la transmisión DIAN falle (contingencia)', async () => {
    const { servicio, escrito, facturacion } = armar({ dianFalla: true });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
      } as never),
    ).resolves.toBeDefined();

    expect(facturacion.transmitir).toHaveBeenCalled();
    expect(escrito.factura).not.toBeNull();
    expect(escrito.documento!.estado).toBe('PENDIENTE_TRANSMISION');
  });

  it('el documento fiscal nace en el OUTBOX con el consecutivo de la resolución', async () => {
    const { servicio, escrito } = armar();
    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
    } as never);

    expect(escrito.documento!.prefijo).toBe('FE');
    expect(escrito.documento!.numero).toBe(11); // numeroActual 10 + 1
    expect(escrito.documento!.tipo).toBe('FACTURA_VENTA');
  });

  // ── Redondeo COP (§5) ─────────────────────────────────────────────────────

  it('acepta el cobro redondeado y registra el ajuste al peso sin tocar el total', async () => {
    // 2 × 10.007 = 20.014 + IVA 19% = 23.816,66 → el cajero cobra 23.800.
    const { servicio, escrito } = armar({ redondeoCop: 50 });
    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10007 }],
      pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
    } as never);

    // El total fiscal queda intacto (subtotal + impuestos), la DIAN lo cuadra.
    expect(escrito.factura!.total).toBe('23816.66');
    expect(escrito.factura!.estado).toBe('PAGADA');

    // Σ pagos == total, y el efectivo real del cajón sigue siendo 23.800.
    const efectivo = escrito.pagos.find((p) => p.metodo === 'EFECTIVO');
    const ajuste = escrito.pagos.find((p) => p.metodo === 'OTRO');
    expect(efectivo!.monto).toBe('23800.00');
    expect(ajuste!.monto).toBe('16.66');
    const suma = escrito.pagos.reduce((a, p) => a + Number(p.monto), 0);
    expect(suma.toFixed(2)).toBe('23816.66');
  });

  it('sin redondeo configurado, un pago corto sigue siendo pago insuficiente', async () => {
    const { servicio } = armar({ redondeoCop: 0 });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10007 }],
        pagos: [{ metodo: 'EFECTIVO', monto: 23800 }],
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('no aplica el ajuste si falta más de un paso de redondeo', async () => {
    const { servicio } = armar({ redondeoCop: 50 });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        pagos: [{ metodo: 'EFECTIVO', monto: 23000 }], // faltan 800, no 16
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('no redondea una venta a crédito', async () => {
    const { servicio, escrito } = armar({ redondeoCop: 50, tercero: CLIENTE });
    await servicio.crear({
      bodegaId: 'b1',
      terceroId: 't1',
      esCredito: true,
      lineas: [{ ...lineaBase, precioUnitario: 10007 }],
      pagos: [],
    } as never);
    expect(escrito.pagos.some((p) => p.metodo === 'OTRO')).toBe(false);
  });

  // ── Cupo de crédito a prueba de carreras ──────────────────────────────────

  it('revierte la venta si el UPDATE atómico del cupo no alcanza', async () => {
    // Simula que otra venta simultánea consumió el cupo entre la validación y
    // el commit: el UPDATE condicional no toca ninguna fila.
    const { servicio } = armar({ tercero: CLIENTE, cupoAlcanza: false });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        terceroId: 't1',
        esCredito: true,
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        pagos: [],
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // ── Trazabilidad: lotes y series ──────────────────────────────────────────

  const CONTADO = { pagos: [{ metodo: 'EFECTIVO', monto: 23800 }] };

  it('asigna el lote por FEFO cuando el cajero no elige uno', async () => {
    const { servicio, escrito, lotes } = armar({ producto: { manejaLote: true } });
    // Devueltos ya ordenados por el servicio de lotes: primero el que vence antes.
    lotes.lotesDisponibles = jest.fn(async () => [
      { id: 'lote-vence-pronto', disponible: 5 },
      { id: 'lote-vence-tarde', disponible: 100 },
    ]);

    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never);

    expect(escrito.kardex[0]!.loteId).toBe('lote-vence-pronto');
  });

  it('salta el lote que no alcanza y toma el siguiente que sí cubre la cantidad', async () => {
    const { servicio, escrito, lotes } = armar({ producto: { manejaLote: true } });
    lotes.lotesDisponibles = jest.fn(async () => [
      { id: 'lote-casi-agotado', disponible: 1 },
      { id: 'lote-con-saldo', disponible: 50 },
    ]);

    // La línea pide 2 unidades: el primer lote no alcanza.
    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never);

    expect(escrito.kardex[0]!.loteId).toBe('lote-con-saldo');
  });

  it('no parte la línea entre lotes: si ninguno cubre la cantidad, avisa', async () => {
    const { servicio, lotes } = armar({ producto: { manejaLote: true } });
    lotes.lotesDisponibles = jest.fn(async () => [
      { id: 'a', disponible: 1 },
      { id: 'b', disponible: 1 },
    ]);

    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        ...CONTADO,
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('avisa cuando el producto maneja lote y no hay ninguno con saldo', async () => {
    const { servicio, lotes } = armar({ producto: { manejaLote: true } });
    lotes.lotesDisponibles = jest.fn(async () => []);

    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        ...CONTADO,
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('verifica el saldo del lote que el cajero eligió a mano', async () => {
    const { servicio, escrito, lotes } = armar({ producto: { manejaLote: true } });

    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000, loteId: 'lote-elegido' }],
      ...CONTADO,
    } as never);

    expect(lotes.verificarSaldoLote).toHaveBeenCalledWith('lote-elegido', 'b1', expect.anything());
    expect(escrito.kardex[0]!.loteId).toBe('lote-elegido');
    // Con lote explícito no se consulta FEFO.
    expect(lotes.lotesDisponibles).not.toHaveBeenCalled();
  });

  it('rechaza indicar lote en un producto que no maneja lotes', async () => {
    const { servicio } = armar();
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000, loteId: 'x' }],
        ...CONTADO,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('exige las series cuando el producto las maneja', async () => {
    const { servicio } = armar({ producto: { manejaSerie: true } });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        ...CONTADO,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('exige tantas series como unidades vendidas', async () => {
    const { servicio } = armar({ producto: { manejaSerie: true } });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        // 2 unidades pero una sola serie
        lineas: [{ ...lineaBase, precioUnitario: 10000, serieIds: ['s1'] }],
        ...CONTADO,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('con series emite un movimiento de kardex por unidad y las marca vendidas', async () => {
    const { servicio, escrito, lotes } = armar({ producto: { manejaSerie: true } });

    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000, serieIds: ['s1', 's2'] }],
      ...CONTADO,
    } as never);

    // Dos movimientos de 1 unidad, cada uno con su serie: así se sabe después
    // a quién se le entregó cuál. El total sigue siendo la cantidad vendida.
    expect(escrito.kardex).toHaveLength(2);
    expect(escrito.kardex.map((m) => m.serieId)).toEqual(['s1', 's2']);
    expect(escrito.kardex.every((m) => Number(m.cantidad) === 1)).toBe(true);
    expect(lotes.marcarVendidas).toHaveBeenCalledWith(['s1', 's2'], expect.anything());
  });

  it('rechaza indicar series en un producto que no las maneja', async () => {
    const { servicio } = armar();
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        lineas: [{ ...lineaBase, precioUnitario: 10000, serieIds: ['s1', 's2'] }],
        ...CONTADO,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // ── Cobro de una orden de taller (RF-SRV) ──
  // Lo que se juega aquí es que el repuesto NO salga dos veces del inventario:
  // ya salió cuando el técnico lo usó en la reparación.

  const OS_TERMINADA = { id: 'os1', numero: 'OS-000001', estado: 'TERMINADA', facturaId: null };

  it('no vuelve a descontar el repuesto que el taller ya consumió', async () => {
    const { servicio, escrito } = armar({
      ordenServicio: OS_TERMINADA,
      materialesServicio: [{ productoId: 'p1', cantidad: '2', costoUnitario: '4000' }],
    });
    await servicio.crear({
      bodegaId: 'b1',
      ordenServicioId: 'os1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never);

    expect(escrito.kardex).toHaveLength(0);
    // Se factura igual: la línea y sus impuestos existen.
    expect(escrito.lineas).toHaveLength(1);
    // Y el costo es el que congeló el taller, no el promedio del momento,
    // para que el margen del servicio sea el real.
    expect(Number(escrito.lineas[0]!.costoUnitario)).toBe(4000);
  });

  it('descuenta solo el excedente si el cliente se lleva más de lo consumido', async () => {
    const { servicio, escrito } = armar({
      ordenServicio: OS_TERMINADA,
      // el taller usó 1; la factura cobra 2 → 1 sale del inventario ahora
      materialesServicio: [{ productoId: 'p1', cantidad: '1', costoUnitario: '4000' }],
    });
    await servicio.crear({
      bodegaId: 'b1',
      ordenServicioId: 'os1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never);

    expect(escrito.kardex).toHaveLength(1);
    expect(Number(escrito.kardex[0]!.cantidad)).toBe(1);
  });

  it('un producto de servicio (mano de obra) se factura sin tocar el inventario', async () => {
    const { servicio, escrito } = armar({ producto: { esServicio: true } });
    await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never);

    expect(escrito.kardex).toHaveLength(0);
    expect(escrito.lineas).toHaveLength(1);
    expect(Number(escrito.lineas[0]!.costoUnitario)).toBe(0);
  });

  /*
    El mostrador escribía la cantidad a devolver a ciegas: el tope real —lo
    vendido MENOS lo ya devuelto— solo lo conocía devoluciones.service, que
    respondía con un error al emitir. Ahora obtener() lo publica por línea.
  */
  it('publica por línea lo ya devuelto y lo que queda por devolver', async () => {
    const { servicio } = armar({
      // 1 unidad (en UDM base) ya volvió por una nota crédito anterior.
      devolucionesPrevias: [{ facturaLineaId: 'fl1', cantidad: '1' }],
    });
    const factura = (await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never)) as unknown as {
      lineas: Array<{ yaDevuelto: number; maxDevolver: number; devolvible: boolean }>;
    };

    expect(factura.lineas[0]!.yaDevuelto).toBe(1);
    expect(factura.lineas[0]!.maxDevolver).toBe(1);
    expect(factura.lineas[0]!.devolvible).toBe(true);
  });

  it('marca la línea como no devolvible cuando ya volvió completa', async () => {
    const { servicio } = armar({
      devolucionesPrevias: [{ facturaLineaId: 'fl1', cantidad: '2' }],
    });
    const factura = (await servicio.crear({
      bodegaId: 'b1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never)) as unknown as {
      lineas: Array<{ maxDevolver: number; devolvible: boolean; motivoNoDevolvible: string | null }>;
    };

    expect(factura.lineas[0]!.maxDevolver).toBe(0);
    expect(factura.lineas[0]!.devolvible).toBe(false);
    expect(factura.lineas[0]!.motivoNoDevolvible).toBe('Ya se devolvió completa');
  });

  it('liga la factura a la orden de taller', async () => {
    const { servicio, escrito } = armar({
      ordenServicio: OS_TERMINADA,
      materialesServicio: [{ productoId: 'p1', cantidad: '2', costoUnitario: '4000' }],
    });
    await servicio.crear({
      bodegaId: 'b1',
      ordenServicioId: 'os1',
      lineas: [{ ...lineaBase, precioUnitario: 10000 }],
      ...CONTADO,
    } as never);

    expect(escrito.servicioActualizado).toEqual({ facturaId: 'f1' });
  });

  it('no cobra dos veces la misma orden de taller', async () => {
    const { servicio } = armar({ ordenServicio: { ...OS_TERMINADA, facturaId: 'f-vieja' } });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        ordenServicioId: 'os1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        ...CONTADO,
      } as never),
    ).rejects.toThrow(/ya fue facturada/);
  });

  it('no cobra una orden que todavía está en reparación', async () => {
    const { servicio } = armar({ ordenServicio: { ...OS_TERMINADA, estado: 'EN_REPARACION' } });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        ordenServicioId: 'os1',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        ...CONTADO,
      } as never),
    ).rejects.toThrow(/termínala antes de cobrarla/);
  });

  it('orden de taller inexistente → NotFound', async () => {
    const { servicio } = armar({ ordenServicio: null });
    await expect(
      servicio.crear({
        bodegaId: 'b1',
        ordenServicioId: 'os-x',
        lineas: [{ ...lineaBase, precioUnitario: 10000 }],
        ...CONTADO,
      } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
