import { InventarioService } from './inventario.service';

/**
 * Kits / combos (RF-INV-04).
 *
 * Lo que se prueba es la parte que no se ve: un kit NO tiene existencias
 * propias —nunca entra al kardex—, así que si el POS le preguntara el saldo
 * directamente vería 0, lo pintaría «Sin stock» en rojo y apagaría el botón
 * Cobrar sobre algo perfectamente vendible. Su existencia es cuántos se pueden
 * ARMAR con las piezas que hay en esa bodega.
 */
describe('InventarioService · existencia de un kit', () => {
  /**
   * Prisma de mentira. `kits` mapea el id del kit a sus piezas y `saldos` la
   * existencia de cada pieza en la bodega.
   */
  function svc(
    kits: Record<string, Array<{ id: string; porKit: string; esServicio?: boolean }>>,
    saldos: Record<string, string>,
  ) {
    const prisma = {
      producto: {
        findMany: jest.fn(async ({ where }: { where: { id: { in: string[] }; esKit?: boolean } }) =>
          where.id.in
            .filter((id) => id in kits)
            .map((id) => ({
              id,
              kitComponentes: (kits[id] ?? []).map((c) => ({
                cantidad: c.porKit,
                productoComponente: { id: c.id, esServicio: !!c.esServicio },
              })),
            })),
        ),
      },
      saldoInventario: {
        findMany: jest.fn(async ({ where }: { where: { productoId: { in: string[] } } }) =>
          where.productoId.in
            .filter((id) => id in saldos)
            .map((id) => ({ productoId: id, cantidad: saldos[id] })),
        ),
      },
    };
    return new InventarioService(prisma as never, {} as never, {} as never);
  }

  /** Saldo que el POS ve para `kitId`. */
  async function stockDelKit(
    s: InventarioService,
    ids: string[],
    kitId: string,
  ): Promise<string | undefined> {
    const filas = await s.stockDe('BOD', ids);
    return filas.find((f) => f.productoId === kitId)?.cantidad;
  }

  it('manda la pieza más escasa: 3 codos y 10 tubos dan 3 kits', async () => {
    const s = svc({ KIT: [{ id: 'codo', porKit: '1' }, { id: 'tubo', porKit: '1' }] }, { codo: '3', tubo: '10' });
    expect(await stockDelKit(s, ['KIT'], 'KIT')).toBe('3');
  });

  it('divide por la cantidad que pide el kit y redondea hacia abajo', async () => {
    // 7 tornillos con 2 por kit son 3 kits y sobra uno: medio kit no se vende.
    const s = svc({ KIT: [{ id: 'torn', porKit: '2' }] }, { torn: '7' });
    expect(await stockDelKit(s, ['KIT'], 'KIT')).toBe('3');
  });

  it('una pieza sin existencia deja el kit en cero aunque sobren las demás', async () => {
    const s = svc({ KIT: [{ id: 'codo', porKit: '1' }, { id: 'tubo', porKit: '1' }] }, { tubo: '500' });
    expect(await stockDelKit(s, ['KIT'], 'KIT')).toBe('0');
  });

  it('la mano de obra incluida no limita: la instalación no se agota', async () => {
    const s = svc(
      { KIT: [{ id: 'tubo', porKit: '1' }, { id: 'instalacion', porKit: '1', esServicio: true }] },
      { tubo: '4' },
    );
    expect(await stockDelKit(s, ['KIT'], 'KIT')).toBe('4');
  });

  it('un kit sin piezas da cero, igual que lo que hace la venta al rechazarlo', async () => {
    const s = svc({ KIT: [] }, { tubo: '99' });
    expect(await stockDelKit(s, ['KIT'], 'KIT')).toBe('0');
  });

  it('el saldo del kit sustituye al suyo propio si por lo que sea tuviera uno', async () => {
    // Un kit no debería tener saldo, pero si un movimiento viejo se lo dejó, lo
    // que vale es lo armable: devolver ambos dejaría al POS eligiendo al azar.
    const s = svc({ KIT: [{ id: 'tubo', porKit: '1' }] }, { KIT: '99', tubo: '2' });
    const filas = await s.stockDe('BOD', ['KIT']);
    expect(filas.filter((f) => f.productoId === 'KIT')).toHaveLength(1);
    expect(filas[0]?.cantidad).toBe('2');
  });

  it('no toca el saldo de los productos normales que van en la misma consulta', async () => {
    const s = svc({ KIT: [{ id: 'tubo', porKit: '1' }] }, { KIT_NO: '12', tubo: '5' });
    const filas = await s.stockDe('BOD', ['KIT', 'KIT_NO']);
    expect(filas.find((f) => f.productoId === 'KIT_NO')?.cantidad).toBe('12');
    expect(filas.find((f) => f.productoId === 'KIT')?.cantidad).toBe('5');
  });
});
