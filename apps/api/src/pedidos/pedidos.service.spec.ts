import { PedidosService } from './pedidos.service';

/**
 * Lo que se prueba aquí es la promesa de la pantalla de pedidos: cuando dice
 * «listo para entregar» tiene que ser verdad. Eso depende de tres cosas fáciles
 * de romper: repartir el stock por antigüedad, convertir a UDM base y no volver
 * a reclamar lo que ya se entregó.
 */
describe('PedidosService · qué se puede entregar hoy', () => {
  const hace = (dias: number) => new Date(Date.now() - dias * 86_400_000);

  type LineaFixture = {
    id: string; productoId: string; udmId: string; cantidad: string; cantidadEntregada: string;
    producto?: { nombre: string; sku: string };
  };
  type PedidoFixture = {
    id: string; numero: string; estado: string; creadoEn: Date; lineas: LineaFixture[];
  };

  /**
   * Prisma de mentira. `saldos` es el stock en UDM base por producto, `factores`
   * el ProductoUdm y `oc` las órdenes de compra en curso.
   */
  function svc(
    pedidos: PedidoFixture[],
    saldos: Record<string, string> = {},
    factores: Array<{ productoId: string; udmId: string; factor: string }> = [],
    oc: Array<{ productoId: string; cantidad: string; cantidadRecibida: string; numero: string }> = [],
  ) {
    const prisma = {
      pedido: {
        findMany: jest.fn(async () =>
          pedidos.map((p) => ({
            ...p,
            tercero: { nombre: 'Cliente', documento: '900', telefono: null },
            lineas: p.lineas.map((l) => ({ ...l, producto: l.producto ?? { nombre: 'Producto', sku: 'SKU' } })),
          })),
        ),
      },
      saldoInventario: {
        groupBy: jest.fn(async ({ where }: { where: { productoId: { in: string[] } } }) =>
          where.productoId.in
            .filter((id) => id in saldos)
            .map((id) => ({ productoId: id, _sum: { cantidad: { toString: () => saldos[id] } } })),
        ),
      },
      productoUdm: { findMany: jest.fn(async () => factores) },
      ordenCompraLinea: {
        findMany: jest.fn(async () =>
          oc.map((o) => ({
            productoId: o.productoId,
            cantidad: o.cantidad,
            cantidadRecibida: o.cantidadRecibida,
            ordenCompra: { numero: o.numero },
          })),
        ),
      },
    };
    return new PedidosService(prisma as never);
  }

  const linea = (over: Partial<LineaFixture> = {}): LineaFixture => ({
    id: 'l1', productoId: 'p1', udmId: 'u-base', cantidad: '10', cantidadEntregada: '0', ...over,
  });

  it('reparte las existencias por antigüedad: la promesa es del que lleva más esperando', async () => {
    // Hay 10 unidades y dos clientes que pidieron 10 cada uno. Sin reparto, la
    // pantalla le prometería las mismas 10 unidades a los dos.
    const pedidos: PedidoFixture[] = [
      { id: 'nuevo', numero: 'PED-2', estado: 'ABIERTO', creadoEn: hace(2), lineas: [linea({ id: 'l-nuevo' })] },
      { id: 'viejo', numero: 'PED-1', estado: 'ABIERTO', creadoEn: hace(20), lineas: [linea({ id: 'l-viejo' })] },
    ];
    const r = await svc(pedidos, { p1: '10' }).listar();
    const viejo = r.find((p) => p.numero === 'PED-1')!;
    const nuevo = r.find((p) => p.numero === 'PED-2')!;
    expect(viejo.listos).toBe(1);
    expect(nuevo.listos).toBe(0);
    expect(nuevo.faltantes).toBe(1);
  });

  it('compara en UDM base: un bulto pedido contra unidades en bodega', async () => {
    const pedidos: PedidoFixture[] = [
      { id: 'a', numero: 'PED-1', estado: 'ABIERTO', creadoEn: hace(1), lineas: [linea({ udmId: 'u-bulto', cantidad: '2' })] },
    ];
    const factores = [{ productoId: 'p1', udmId: 'u-bulto', factor: '50' }];
    // 100 unidades = 2 bultos exactos: alcanza.
    expect((await svc(pedidos, { p1: '100' }, factores).listar())[0]!.listos).toBe(1);
    // 60 unidades no completan el segundo bulto: es una línea a medias.
    const corto = (await svc(pedidos, { p1: '60' }, factores).listar())[0]!;
    expect(corto.listos).toBe(0);
    expect(corto.faltantes).toBe(1);
  });

  it('lo ya entregado no vuelve a reclamar stock ni cuenta como pendiente', async () => {
    const pedidos: PedidoFixture[] = [
      {
        id: 'a', numero: 'PED-1', estado: 'PARCIAL', creadoEn: hace(3),
        lineas: [
          linea({ id: 'entregada', cantidad: '10', cantidadEntregada: '10' }),
          linea({ id: 'pendiente', productoId: 'p2', cantidad: '5' }),
        ],
      },
    ];
    const r = (await svc(pedidos, { p1: '0', p2: '5' }).listar())[0]!;
    expect(r.entregados).toBe(1);
    expect(r.listos).toBe(1);
    expect(r.faltantes).toBe(0);
  });

  it('un pedido cerrado no reclama existencias aunque venga de antes del cambio', async () => {
    // Los encargos entregados por el POS viejo quedaron con cantidadEntregada
    // en cero. Si el cálculo los tomara en serio, se comerían el stock del
    // cliente que sí está esperando.
    const pedidos: PedidoFixture[] = [
      { id: 'viejo', numero: 'PED-1', estado: 'COMPLETADO', creadoEn: hace(40), lineas: [linea({ id: 'l-cerrada' })] },
      { id: 'vivo', numero: 'PED-2', estado: 'ABIERTO', creadoEn: hace(5), lineas: [linea({ id: 'l-viva' })] },
    ];
    const r = await svc(pedidos, { p1: '10' }).listar();
    expect(r.find((p) => p.numero === 'PED-1')!.entregados).toBe(1);
    expect(r.find((p) => p.numero === 'PED-2')!.listos).toBe(1);
  });

  it('dice en qué orden de compra viene lo que falta, y no cuenta las ya recibidas', async () => {
    const pedidos: PedidoFixture[] = [
      { id: 'a', numero: 'PED-1', estado: 'ABIERTO', creadoEn: hace(4), lineas: [linea({ productoId: 'p9' })] },
    ];
    const conOc = await svc(pedidos, {}, [], [
      { productoId: 'p9', cantidad: '20', cantidadRecibida: '0', numero: 'OC-00118' },
      { productoId: 'p9', cantidad: '20', cantidadRecibida: '20', numero: 'OC-00100' },
    ]).listar();
    expect(conOc[0]!.enCompra).toEqual(['OC-00118']);

    const sinOc = await svc(pedidos, {}).listar();
    expect(sinOc[0]!.enCompra).toEqual([]);
  });
});
