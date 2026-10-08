/**
 * Seed de catálogo de inventario (datos de demostración para revisión).
 * Idempotente: upsert por SKU y por (producto, bodega). Crea productos, UDMs
 * de venta, categorías y stock inicial por bodega vía kardex (append-only) +
 * proyección de saldo. Algunos productos quedan bajo el mínimo para alimentar
 * la vista de reorden/alertas.
 *
 * Ejecutar:  cd packages/db && DATABASE_URL=... npx tsx prisma/seed-inventario.ts
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

type P = {
  sku: string;
  nombre: string;
  descripcion: string;
  categoria: string;
  costo: number;
  precio: number;
  min: number;
  extra?: { codigo: string; factor: number }; // UDM de venta adicional
  manejaSerie?: boolean;
  manejaLote?: boolean;
  stock: [number, number, number]; // [Yopal, Villanueva, Monterrey]
};

const PRODUCTOS: P[] = [
  { sku: 'CEM-GRIS-50', nombre: 'Cemento Gris 50kg', descripcion: 'Cemento gris uso general, bulto 50kg', categoria: 'Construcción', costo: 28000, precio: 34900, min: 40, stock: [120, 60, 35] },
  { sku: 'VAR-38-6M', nombre: 'Varilla corrugada 3/8" x 6m', descripcion: 'Varilla de hierro corrugado figurado', categoria: 'Construcción', costo: 22000, precio: 27500, min: 60, stock: [80, 45, 20] },
  { sku: 'PIN-VIN-BLA-1', nombre: 'Pintura Vinilo Blanco 1 Galón', descripcion: 'Pintura vinílica tipo 1 lavable', categoria: 'Pinturas', costo: 65000, precio: 89900, min: 20, stock: [8, 6, 3] },
  { sku: 'PVC-12-3M', nombre: 'Tubo PVC presión 1/2" x 3m', descripcion: 'Tubería PVC para agua potable', categoria: 'Fontanería', costo: 8500, precio: 12500, min: 50, stock: [140, 90, 60] },
  { sku: 'COD-PVC-12', nombre: 'Codo PVC 1/2" x 90°', descripcion: 'Accesorio codo PVC presión', categoria: 'Fontanería', costo: 900, precio: 1800, min: 100, extra: { codigo: 'CAJA', factor: 50 }, stock: [600, 350, 220] },
  { sku: 'CAB-THHN-12', nombre: 'Cable THHN #12 (rollo 100m)', descripcion: 'Cable eléctrico THHN calibre 12 AWG', categoria: 'Eléctricos', costo: 120000, precio: 159000, min: 15, stock: [10, 7, 4] },
  { sku: 'INT-SEN', nombre: 'Interruptor sencillo', descripcion: 'Interruptor de pared 1 módulo', categoria: 'Eléctricos', costo: 4500, precio: 7900, min: 80, extra: { codigo: 'CAJA', factor: 20 }, stock: [220, 130, 90] },
  { sku: 'MAR-CARP-16', nombre: 'Martillo carpintero 16oz', descripcion: 'Martillo uña, mango fibra de vidrio', categoria: 'Herramientas', costo: 18000, precio: 26900, min: 12, stock: [30, 18, 9] },
  { sku: 'TAL-PERC-12', nombre: 'Taladro percutor 1/2" 700W', descripcion: 'Taladro percutor profesional con maletín', categoria: 'Herramientas', costo: 185000, precio: 249000, min: 6, manejaSerie: true, stock: [3, 2, 1] },
  { sku: 'DIS-CORTE-7', nombre: 'Disco corte metal 7"', descripcion: 'Disco abrasivo corte de metal', categoria: 'Herramientas', costo: 3200, precio: 5500, min: 50, extra: { codigo: 'CAJA', factor: 25 }, stock: [180, 100, 70] },
  { sku: 'TOR-DW-1', nombre: 'Tornillo drywall 1" (caja x1000)', descripcion: 'Tornillo punta aguda para drywall', categoria: 'Tornillería', costo: 35, precio: 80, min: 2000, extra: { codigo: 'CAJA', factor: 1000 }, stock: [15000, 8000, 5000] },
  { sku: 'SIL-TRANS', nombre: 'Silicona transparente', descripcion: 'Sellador de silicona uso general', categoria: 'Construcción', costo: 7800, precio: 11900, min: 40, extra: { codigo: 'CAJA', factor: 24 }, stock: [96, 60, 30] },
  { sku: 'GUA-CARNAZA', nombre: 'Guantes de carnaza', descripcion: 'Guantes de seguridad en carnaza', categoria: 'Herramientas', costo: 6500, precio: 9900, min: 30, stock: [70, 40, 25] },
  { sku: 'LLA-PASO-12', nombre: 'Llave de paso 1/2"', descripcion: 'Registro/llave de paso para agua', categoria: 'Fontanería', costo: 12000, precio: 17900, min: 25, manejaLote: true, stock: [12, 6, 4] },
];

async function categoriaId(nombre: string): Promise<string> {
  const found = await prisma.categoria.findFirst({ where: { nombre } });
  if (found) return found.id;
  const created = await prisma.categoria.create({ data: { nombre } });
  return created.id;
}

async function main() {
  console.log('🌱 Seed inventario: catálogo de ferretería…');

  const und = await prisma.unidadMedida.findUnique({ where: { codigo: 'UND' } });
  if (!und) throw new Error('Falta UDM base UND (corre el seed principal primero)');

  const bodegas = await prisma.bodega.findMany({ orderBy: { codigo: 'asc' } });
  const byCode = (c: string) => bodegas.find((b) => b.codigo === c);
  const orden = [byCode('YOP'), byCode('VIL'), byCode('MON')];
  if (orden.some((b) => !b)) throw new Error('Faltan bodegas YOP/VIL/MON');

  const listaGeneral = await prisma.listaPrecio.findFirst({ where: { esDefault: true } });

  let creados = 0;
  for (const p of PRODUCTOS) {
    const catId = await categoriaId(p.categoria);

    const extraUdm = p.extra
      ? await prisma.unidadMedida.findUnique({ where: { codigo: p.extra.codigo } })
      : null;

    const prod = await prisma.producto.upsert({
      where: { sku: p.sku },
      update: {
        nombre: p.nombre,
        descripcion: p.descripcion,
        categoriaId: catId,
        costoPromedio: p.costo,
        precioVenta: p.precio,
        stockMinimo: p.min,
        manejaSerie: p.manejaSerie ?? false,
        manejaLote: p.manejaLote ?? false,
      },
      create: {
        sku: p.sku,
        nombre: p.nombre,
        descripcion: p.descripcion,
        categoriaId: catId,
        costoPromedio: p.costo,
        precioVenta: p.precio,
        stockMinimo: p.min,
        manejaSerie: p.manejaSerie ?? false,
        manejaLote: p.manejaLote ?? false,
        udms: {
          create: [
            { udmId: und.id, factor: 1, esBase: true },
            ...(extraUdm ? [{ udmId: extraUdm.id, factor: p.extra!.factor, esBase: false }] : []),
          ],
        },
        ...(listaGeneral
          ? { precios: { create: [{ listaId: listaGeneral.id, udmId: und.id, precio: p.precio }] } }
          : {}),
      },
    });

    // Stock por bodega vía kardex (idempotente por refTipo SEED-INV).
    for (let i = 0; i < orden.length; i++) {
      const bodega = orden[i]!;
      const cantidad = p.stock[i];
      if (cantidad <= 0) continue;
      const existe = await prisma.movimientoInventario.findFirst({
        where: { productoId: prod.id, bodegaId: bodega.id, refTipo: 'SEED-INV' },
      });
      if (!existe) {
        await prisma.movimientoInventario.create({
          data: {
            productoId: prod.id,
            bodegaId: bodega.id,
            tipo: 'ENTRADA',
            cantidad,
            costoUnitario: p.costo,
            refTipo: 'SEED-INV',
            nota: 'Stock inicial de demostración',
          },
        });
      }
      await prisma.saldoInventario.upsert({
        where: { productoId_bodegaId: { productoId: prod.id, bodegaId: bodega.id } },
        update: { cantidad, costoPromedio: p.costo },
        create: { productoId: prod.id, bodegaId: bodega.id, cantidad, costoPromedio: p.costo },
      });
    }
    creados++;
  }

  console.log(`✅ Inventario sembrado: ${creados} productos en 3 bodegas.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
