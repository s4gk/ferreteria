import { EstadoDocumentoFiscal } from '@ferreteria/db';
import { FacturacionService } from './facturacion.service';

/**
 * Tests del PUERTO de facturación electrónica (RF-FE / RF-POS-05/07).
 *
 * Este es el contrato exacto contra el que se enchufará el Proveedor Tecnológico
 * real (Alegra). Lo que se prueba aquí es el payload que el PT va a recibir y la
 * resiliencia: emisor/receptor correctos, totales que CUADRAN con la suma de
 * líneas (la DIAN rechaza si no), nota crédito referenciando el CUFE original, y
 * que una caída del PT deje el documento en CONTINGENCIA sin lanzar (la venta ya
 * está firme).
 */
describe('FacturacionService · contrato con el PT (DIAN)', () => {
  const empresa = { nit: '901234567', dv: '8', razonSocial: 'Ferretería El Llano S.A.S.' };

  function armar(doc: Record<string, unknown>, feResultado?: unknown, feFalla?: Error) {
    const emitido: unknown[] = [];
    const persistido: Record<string, unknown>[] = [];

    const prisma = {
      documentoFiscal: {
        findUnique: jest.fn(async () => doc),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          persistido.push(data);
          return { id: 'doc1', ...data };
        }),
      },
      configuracionEmpresa: { findFirst: jest.fn(async () => empresa) },
    };

    const fe = {
      emitir: jest.fn(async (input: unknown) => {
        emitido.push(input);
        if (feFalla) throw feFalla;
        return feResultado ?? { exito: true, estado: 'ACEPTADO', cufe: 'CUFE-NUEVO' };
      }),
      legalizarContingencia: jest.fn(async (input: unknown) => {
        emitido.push(input);
        if (feFalla) throw feFalla;
        return feResultado ?? { exito: true, estado: 'ACEPTADO', cufe: 'CUFE-LEGALIZADO' };
      }),
    };

    return { servicio: new FacturacionService(prisma as never, fe as never), emitido, persistido, fe };
  }

  const facturaBase = {
    id: 'f1',
    subtotal: '20000.00',
    impuestoTotal: '3800.00',
    total: '23800.00',
    tercero: null,
    adquirenteDocumento: null,
    adquirenteNombre: null,
    adquirenteEmail: null,
    documentoFiscal: null,
    lineas: [
      {
        id: 'l1',
        cantidad: '2.0000',
        cantidadBase: '2.0000',
        precioUnitario: '10000.00',
        descuento: '0.00',
        subtotal: '20000.00',
        costoUnitario: '6000.0000',
        producto: { nombre: 'Cemento gris 50kg' },
        impuestos: [{ tarifa: '0.1900', valor: '3800.00' }],
      },
    ],
  };

  const docFactura = (over: Record<string, unknown> = {}) => ({
    id: 'doc1',
    prefijo: 'FE',
    numero: 11,
    esContingencia: false,
    factura: facturaBase,
    devolucion: null,
    devolucionProveedor: null,
    ...over,
  });

  // ── Factura de venta ──────────────────────────────────────────────────────

  it('arma el payload de FACTURA_VENTA con emisor, consecutivo y líneas', async () => {
    const { servicio, emitido } = armar(docFactura());
    await servicio.transmitir('doc1');

    const p = emitido[0] as Record<string, any>;
    expect(p.tipo).toBe('FACTURA_VENTA');
    expect(p.prefijo).toBe('FE');
    expect(p.numero).toBe(11);
    expect(p.emisor.nit).toBe('901234567');
    expect(p.lineas).toHaveLength(1);
    expect(p.lineas[0].descripcion).toBe('Cemento gris 50kg');
    expect(p.lineas[0].baseGravable).toBe('20000.00');
  });

  it('el total del documento CUADRA con la suma de líneas + impuestos (validación DIAN)', async () => {
    const { servicio, emitido } = armar(docFactura());
    await servicio.transmitir('doc1');

    const p = emitido[0] as Record<string, any>;
    const sumaBases = p.lineas.reduce((a: number, l: any) => a + Number(l.baseGravable), 0);
    const sumaImp = p.lineas.reduce(
      (a: number, l: any) => a + l.impuestos.reduce((s: number, i: any) => s + Number(i.valor), 0),
      0,
    );
    expect(sumaBases).toBeCloseTo(Number(p.subtotal), 2);
    expect(sumaImp).toBeCloseTo(Number(p.impuestoTotal), 2);
    expect(Number(p.total)).toBeCloseTo(sumaBases + sumaImp, 2);
  });

  it('usa CONSUMIDOR FINAL (222222222222) cuando la venta no identifica al cliente', async () => {
    const { servicio, emitido } = armar(docFactura());
    await servicio.transmitir('doc1');
    expect((emitido[0] as any).receptor.documento).toBe('222222222222');
  });

  it('usa el adquiriente OCASIONAL cuando se capturaron sus datos sin registrarlo', async () => {
    const { servicio, emitido } = armar(
      docFactura({
        factura: {
          ...facturaBase,
          adquirenteDocumento: '1118534567',
          adquirenteNombre: 'Pedro Ruiz',
          adquirenteEmail: 'pedro@mail.com',
        },
      }),
    );
    await servicio.transmitir('doc1');
    const r = (emitido[0] as any).receptor;
    expect(r.documento).toBe('1118534567');
    expect(r.nombre).toBe('Pedro Ruiz');
  });

  it('el cliente REGISTRADO tiene prioridad sobre el ocasional', async () => {
    const { servicio, emitido } = armar(
      docFactura({
        factura: {
          ...facturaBase,
          tercero: { documento: '900111222', nombre: 'Construcciones Llano SAS', email: 'c@llano.co' },
          adquirenteDocumento: '1118534567',
          adquirenteNombre: 'Pedro Ruiz',
        },
      }),
    );
    await servicio.transmitir('doc1');
    expect((emitido[0] as any).receptor.documento).toBe('900111222');
  });

  // ── Persistencia del resultado ────────────────────────────────────────────

  it('persiste ACEPTADO con el CUFE devuelto por el PT', async () => {
    const { servicio, persistido } = armar(docFactura());
    await servicio.transmitir('doc1');
    expect(persistido[0]!.estado).toBe(EstadoDocumentoFiscal.ACEPTADO);
    expect(persistido[0]!.cufe).toBe('CUFE-NUEVO');
    expect(persistido[0]!.transmitidoEn).toBeInstanceOf(Date);
  });

  it('persiste RECHAZADO con el mensaje de error del PT', async () => {
    const { servicio, persistido } = armar(docFactura(), {
      exito: false,
      estado: 'RECHAZADO',
      mensaje: 'NIT del adquiriente inválido',
    });
    await servicio.transmitir('doc1');
    expect(persistido[0]!.estado).toBe(EstadoDocumentoFiscal.RECHAZADO);
    expect(persistido[0]!.mensajeError).toBe('NIT del adquiriente inválido');
  });

  // ── Resiliencia (RF-POS-07): la caja nunca se detiene ─────────────────────

  it('si el PT no responde deja el documento en CONTINGENCIA y NO lanza', async () => {
    const { servicio, persistido } = armar(docFactura(), undefined, new Error('ETIMEDOUT'));
    await expect(servicio.transmitir('doc1')).resolves.toBeDefined();

    expect(persistido[0]!.estado).toBe(EstadoDocumentoFiscal.CONTINGENCIA);
    expect(persistido[0]!.esContingencia).toBe(true);
    expect(String(persistido[0]!.mensajeError)).toContain('ETIMEDOUT');
  });

  it('un documento marcado como contingencia se LEGALIZA, no se emite normal', async () => {
    const { servicio, fe } = armar(docFactura({ esContingencia: true }));
    await servicio.transmitir('doc1');
    expect(fe.legalizarContingencia).toHaveBeenCalled();
    expect(fe.emitir).not.toHaveBeenCalled();
  });

  // ── Nota crédito (devolución) ─────────────────────────────────────────────

  const docNotaCredito = {
    id: 'doc2',
    prefijo: 'NC',
    numero: 1,
    esContingencia: false,
    factura: null,
    devolucionProveedor: null,
    devolucion: {
      id: 'dev1',
      factura: {
        ...facturaBase,
        documentoFiscal: { cufe: 'CUFE-ORIGINAL', prefijo: 'FE', numero: 11 },
      },
      lineas: [{ facturaLineaId: 'l1', cantidad: '1.0000', valor: '11900.00' }],
    },
  };

  it('la NOTA CRÉDITO referencia el CUFE de la factura original', async () => {
    const { servicio, emitido } = armar(docNotaCredito);
    await servicio.transmitir('doc2');

    const p = emitido[0] as Record<string, any>;
    expect(p.tipo).toBe('NOTA_CREDITO');
    expect(p.documentoReferencia.cufe).toBe('CUFE-ORIGINAL');
    expect(p.documentoReferencia.prefijo).toBe('FE');
    expect(p.documentoReferencia.numero).toBe(11);
  });

  it('la NOTA CRÉDITO es PROPORCIONAL a lo devuelto (1 de 2 unidades = mitad)', async () => {
    const { servicio, emitido } = armar(docNotaCredito);
    await servicio.transmitir('doc2');

    const p = emitido[0] as Record<string, any>;
    expect(Number(p.subtotal)).toBeCloseTo(10000, 2); // mitad de 20.000
    expect(Number(p.impuestoTotal)).toBeCloseTo(1900, 2); // mitad del IVA
    expect(Number(p.total)).toBeCloseTo(11900, 2);
  });

  it('la nota crédito nunca excede el valor de la factura original', async () => {
    const { servicio, emitido } = armar(docNotaCredito);
    await servicio.transmitir('doc2');
    const p = emitido[0] as Record<string, any>;
    expect(Number(p.total)).toBeLessThanOrEqual(Number(facturaBase.total));
  });

  // ── Nota débito (devolución a proveedor) ──────────────────────────────────

  it('la NOTA DÉBITO al proveedor liquida el IVA según la clasificación del producto', async () => {
    const { servicio, emitido } = armar({
      id: 'doc3',
      prefijo: 'ND',
      numero: 1,
      esContingencia: false,
      factura: null,
      devolucion: null,
      devolucionProveedor: {
        proveedor: { documento: '830555444', nombre: 'Distribuidora XYZ', email: null },
        lineas: [
          {
            cantidad: '5.0000',
            costoUnitario: '1000.0000',
            producto: { nombre: 'Codo PVC 1/2', clasificacionIva: 'GRAVADO_19' },
          },
        ],
      },
    });
    await servicio.transmitir('doc3');

    const p = emitido[0] as Record<string, any>;
    expect(p.tipo).toBe('NOTA_DEBITO');
    expect(p.receptor.documento).toBe('830555444');
    expect(Number(p.subtotal)).toBeCloseTo(5000, 2);
    expect(Number(p.impuestoTotal)).toBeCloseTo(950, 2); // 19% de 5.000
  });

  it('un producto EXCLUIDO no lleva IVA en la nota débito', async () => {
    const { servicio, emitido } = armar({
      id: 'doc4', prefijo: 'ND', numero: 2, esContingencia: false,
      factura: null, devolucion: null,
      devolucionProveedor: {
        proveedor: { documento: '830555444', nombre: 'Distribuidora XYZ', email: null },
        lineas: [
          { cantidad: '5.0000', costoUnitario: '1000.0000', producto: { nombre: 'X', clasificacionIva: 'EXCLUIDO' } },
        ],
      },
    });
    await servicio.transmitir('doc4');

    const p = emitido[0] as Record<string, any>;
    expect(Number(p.impuestoTotal)).toBe(0);
    expect(p.lineas[0].impuestos).toHaveLength(0);
  });
});
