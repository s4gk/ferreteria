import { InventarioService } from './inventario.service';

/**
 * Búsqueda predictiva del POS. Lo que se prueba aquí es el ORDEN: con dos
 * letras, `contains` a secas devuelve lo que Postgres tenga a mano, así que al
 * teclear "ca" el cajero podía ver primero "Guantes de carnaza" y el "Cable"
 * obvio quedaba enterrado. En un mostrador eso es leer la lista entera con el
 * cliente esperando.
 */
describe('InventarioService · búsqueda predictiva del POS', () => {
  const CATALOGO = [
    { id: '1', nombre: 'Guantes de carnaza', sku: 'SEG-GUA-01', codigoBarras: '7701', udms: [], categoria: null },
    { id: '2', nombre: 'Cemento Gris 50kg', sku: 'CEM-GRI-50', codigoBarras: '7702', udms: [], categoria: null },
    { id: '3', nombre: 'Taladro percutor 1/2" 700W', sku: 'TAL-PERC-12', codigoBarras: '7703', udms: [], categoria: null },
    { id: '4', nombre: 'Martillo carpintero 16oz', sku: 'MART-CARP-16', codigoBarras: '7704', udms: [], categoria: null },
    { id: '5', nombre: 'Cable THHN #12', sku: 'CAB-THHN-12', codigoBarras: '7705', udms: [], categoria: null },
  ];

  /** Prisma de mentira que aplica el mismo filtro AND/OR que pide el servicio. */
  function svc(catalogo = CATALOGO, saldos: Record<string, string> = {}) {
    const prisma = {
      producto: {
        findMany: jest.fn(
          async ({ where }: { where: { AND?: Array<{ OR: Array<Record<string, { contains: string }>> }> } }) =>
            // Sin `AND` no es la búsqueda: es la consulta de kits que hace
            // `stockDe` para saber cuántos se pueden armar. Este catálogo no
            // tiene kits, así que no devuelve ninguno.
            !where.AND
              ? []
              : catalogo.filter((p) =>
              // AND entre palabras, OR entre campos: igual que la consulta real.
              where.AND!.every((palabra) =>
                palabra.OR.some((campoCond) => {
                  const [campo, cond] = Object.entries(campoCond)[0] as [string, { contains: string }];
                  const valor = String((p as Record<string, unknown>)[campo] ?? '');
                  return valor.toLowerCase().includes(cond.contains.toLowerCase());
                }),
              ),
            ),
        ),
      },
      saldoInventario: {
        findMany: jest.fn(async ({ where }: { where: { productoId: { in: string[] } } }) =>
          where.productoId.in
            .filter((id) => id in saldos)
            .map((id) => ({ productoId: id, cantidad: { toString: () => saldos[id] } })),
        ),
        // Suma de todas las bodegas: lo que se devuelve cuando no se pide una.
        groupBy: jest.fn(async ({ where }: { where: { productoId: { in: string[] } } }) =>
          where.productoId.in
            .filter((id) => id in saldos)
            .map((id) => ({ productoId: id, _sum: { cantidad: { toString: () => saldos[id] } } })),
        ),
      },
    };
    return new InventarioService(prisma as never, {} as never, {} as never);
  }

  const nombres = (r: unknown) => (r as Array<{ nombre: string }>).map((p) => p.nombre);

  it('sugiere desde dos letras y pone primero lo que EMPIEZA por el término', async () => {
    const r = await svc().buscarProductos('ca', 10);
    expect(nombres(r)[0]).toBe('Cable THHN #12'); // no "Guantes de carnaza"
    expect(nombres(r)).toContain('Guantes de carnaza'); // pero sigue apareciendo
  });

  it('encuentra por el comienzo de cualquier palabra del nombre', async () => {
    const r = await svc().buscarProductos('perc', 10);
    expect(nombres(r)).toEqual(['Taladro percutor 1/2" 700W']);
  });

  it('busca por palabras sueltas: cada una debe aparecer en algún campo', async () => {
    expect(nombres(await svc().buscarProductos('mart 16', 10))).toEqual(['Martillo carpintero 16oz']);
    // Una palabra que no está en ningún campo descarta el producto.
    expect(await svc().buscarProductos('mart azul', 10)).toEqual([]);
  });

  it('el código exacto gana a cualquier coincidencia por nombre', async () => {
    const r = await svc().buscarProductos('7702', 10);
    expect(nombres(r)[0]).toBe('Cemento Gris 50kg');
  });

  it('la búsqueda vacía no devuelve el catálogo entero', async () => {
    expect(await svc().buscarProductos('   ', 10)).toEqual([]);
  });

  it('respeta el límite después de ordenar, no antes', async () => {
    // 'a' aparece en los cuatro; el que empieza por 'a' no existe, así que
    // manda el orden alfabético, pero el corte es de 2.
    const r = await svc().buscarProductos('a', 2);
    expect(r).toHaveLength(2);
  });

  it('con bodegaId cada producto trae su stock (0 si no tiene saldo)', async () => {
    const r = (await svc(CATALOGO, { '5': '113.5' }).buscarProductos('ca', 10, true, 'bod1')) as unknown as Array<{
      nombre: string; stock: string;
    }>;
    expect(r.find((p) => p.nombre === 'Cable THHN #12')!.stock).toBe('113.5');
    expect(r.find((p) => p.nombre === 'Guantes de carnaza')!.stock).toBe('0');
  });

  it('sin bodegaId no inventa el stock de una bodega concreta', async () => {
    const r = (await svc().buscarProductos('ca', 10)) as unknown as Array<Record<string, unknown>>;
    expect('stock' in r[0]!).toBe(false);
  });

  it('sin bodegaId devuelve el saldo SUMADO de todas las bodegas', async () => {
    // Quien toma un encargo necesita saber si el producto existe en la empresa,
    // no en la bodega donde está parado: si hay en otra sede, es un traslado, no
    // un faltante que haya que pedirle al proveedor.
    const r = (await svc(CATALOGO, { '5': '113.5' }).buscarProductos('ca', 10)) as unknown as Array<{
      nombre: string; stockTotal: string;
    }>;
    expect(r.find((p) => p.nombre === 'Cable THHN #12')!.stockTotal).toBe('113.5');
    expect(r.find((p) => p.nombre === 'Guantes de carnaza')!.stockTotal).toBe('0');
  });

  it('stockDe no consulta la base si no le pasan productos', async () => {
    const s = svc();
    expect(await s.stockDe('bod1', [])).toEqual([]);
  });
});
