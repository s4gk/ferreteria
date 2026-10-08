/**
 * Datos de demostración para el VÍDEO comercial del agente de WhatsApp.
 *
 *   cd packages/db && DATABASE_URL=…5433… npx tsx prisma/seed-demo-video.ts [--deshacer]
 *
 * Por qué existe: el vídeo enseña al dueño preguntándole al bot «¿cuánto
 * vendimos ayer?», y la base de demostración tenía cuatro facturas de $369.555
 * en todo el día. La respuesta era correcta y quedaba mal. Aquí se siembra un
 * día de ventas creíble para una ferretería de cuatro sedes en Casanare, y unos
 * cuantos productos por debajo del mínimo.
 *
 * Lo que NO se toca: el catálogo, los precios y las existencias que el agente le
 * enseña al CLIENTE en el vídeo (cemento gris de 50 kg, alambre de púas). Esas
 * respuestas ya eran buenas y cambiarlas sería rehacer el guion.
 *
 * Todo lo que crea va marcado con `MARCA` en la referencia del pago, así que
 * `--deshacer` lo borra sin tocar nada más. Determinista: la misma semilla da
 * las mismas facturas, para poder regrabar una toma y que los números cuadren
 * con la locución ya grabada.
 */
import { PrismaClient, type MetodoPago, type EstadoFactura } from '@prisma/client';

const prisma = new PrismaClient();

/** Sello para poder deshacer exactamente esto y nada más. */
const MARCA = 'demo-video-wa';

/** El día que el vídeo llama "ayer", en hora de Bogotá. */
const AYER = process.env.DEMO_FECHA ?? new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

/** Aleatorio reproducible (mulberry32): la misma semilla, las mismas facturas. */
function dado(semilla: number) {
  return () => {
    semilla |= 0; semilla = (semilla + 0x6d2b79f5) | 0;
    let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r = dado(20260906);
const entre = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const elige = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
const round50 = (n: number) => Math.round(n / 50) * 50;

/** Instante UTC de una hora de Bogotá de ese día (Colombia no tiene horario de verano). */
const enBogota = (hora: number, minuto: number) =>
  new Date(`${AYER}T${String(hora).padStart(2, '0')}:${String(minuto).padStart(2, '0')}:00-05:00`);

/** Productos que el vídeo enseña "acabándose", con lo que debe quedar de cada uno. */
const SE_ESTAN_ACABANDO: { sku: string; dejar: number }[] = [
  { sku: 'DIS-CORTE-45', dejar: 18 },   // mínimo 60
  { sku: 'GUA-CARNAZA', dejar: 9 },     // mínimo 30
  { sku: 'PIN-VIN-BLA-1', dejar: 2 },   // mínimo 8
];

async function deshacer() {
  const facturas = await prisma.factura.findMany({
    where: { pagos: { some: { referencia: MARCA } } },
    select: { id: true },
  });
  const ids = facturas.map((f) => f.id);
  if (!ids.length) return console.log('No hay nada sembrado que deshacer.');
  await prisma.cuentaPorCobrar.deleteMany({ where: { facturaId: { in: ids } } });
  await prisma.factura.deleteMany({ where: { id: { in: ids } } }); // líneas y pagos van en cascada
  console.log(`Borradas ${ids.length} facturas del vídeo. Las existencias NO se reponen: eso se hace con el seed de inventario.`);
}

async function main() {
  if (process.argv.includes('--deshacer')) return deshacer();

  const bodegas = await prisma.bodega.findMany({ where: { activa: true } });
  const porCodigo = (c: string) => bodegas.find((b) => b.codigo === c);
  // Reparto por sede: la principal vende más que las tres del sur juntas.
  const reparto = [
    ...Array(6).fill(porCodigo('YOP')),
    ...Array(2).fill(porCodigo('VIL')),
    ...Array(1).fill(porCodigo('AGZ')),
    ...Array(1).fill(porCodigo('MON')),
  ].filter(Boolean);
  if (!reparto.length) throw new Error('No hay bodegas activas.');

  const usuarios = await prisma.usuario.findMany({ where: { activo: true }, select: { id: true } });
  const clientes = await prisma.tercero.findMany({ where: { esCliente: true }, select: { id: true }, take: 40 });
  const productos = await prisma.producto.findMany({
    where: { activo: true, esServicio: false, precioVenta: { gt: 0 } },
    select: { id: true, precioVenta: true, costoPromedio: true, udms: { select: { udmId: true, esBase: true } } },
    take: 400,
  });
  if (!productos.length) throw new Error('No hay productos con precio.');
  const udmBase = (p: (typeof productos)[number]) => p.udms.find((u) => u.esBase)?.udmId ?? p.udms[0]?.udmId;

  const yaSembrado = await prisma.factura.count({ where: { pagos: { some: { referencia: MARCA } } } });
  if (yaSembrado) {
    console.log(`Ya había ${yaSembrado} facturas sembradas; se borran para no duplicar el día.`);
    await deshacer();
  }

  // ── El día de ventas ──────────────────────────────────────────────────────
  const CUANTAS = 44;
  let totalDia = 0;
  for (let i = 0; i < CUANTAS; i++) {
    // De 7:10 a 19:00, con más movimiento a media mañana y al final de la tarde.
    const minutoDelDia = 430 + Math.floor((i / CUANTAS) * 710) + entre(-14, 14);
    const cuando = enBogota(Math.floor(minutoDelDia / 60), minutoDelDia % 60);

    const cuantasLineas = r() < 0.42 ? 1 : entre(2, 4);
    const lineas = [];
    let subtotal = 0, impuesto = 0;
    for (let l = 0; l < cuantasLineas; l++) {
      const p = elige(productos);
      const udmId = udmBase(p);
      if (!udmId) continue;
      const precio = Number(p.precioVenta);
      // Lo barato se lleva por puñados; lo caro, de a uno. Calibrado para que el
      // ticket promedio quede donde de verdad queda en una ferretería —doscientos
      // y pico mil— y no en un número que delate que los datos son de mentira.
      const cantidad = precio < 3000 ? entre(3, 18) : precio < 40000 ? entre(1, 4) : r() < 0.2 ? 2 : 1;
      const sub = round50(precio * cantidad);
      subtotal += sub;
      impuesto += Math.round(sub * 0.19);
      lineas.push({
        productoId: p.id, udmId, cantidad, cantidadBase: cantidad,
        precioUnitario: precio, subtotal: sub, costoUnitario: Number(p.costoPromedio) || 0,
      });
    }
    if (!lineas.length) continue;
    const total = subtotal + impuesto;
    totalDia += total;

    // Una ferretería cobra casi todo de contado; el crédito es del contratista.
    const suerte = r();
    const estado: EstadoFactura = suerte < 0.84 ? 'PAGADA' : suerte < 0.95 ? 'CREDITO' : 'PARCIAL';
    const metodo: MetodoPago = estado !== 'PAGADA' ? 'CREDITO'
      : r() < 0.52 ? 'EFECTIVO' : r() < 0.7 ? 'DATAFONO' : 'TRANSFERENCIA';
    const cliente = estado === 'PAGADA' && r() < 0.55 ? null : elige(clientes);

    const factura = await prisma.factura.create({
      data: {
        bodegaId: elige(reparto)!.id,
        terceroId: cliente?.id,
        vendedorId: elige(usuarios)?.id,
        estado,
        subtotal, impuestoTotal: impuesto, total,
        creadoEn: cuando, actualizadoEn: cuando,
        lineas: { create: lineas },
        pagos: {
          create: [{
            metodo,
            monto: estado === 'PARCIAL' ? round50(total / 2) : total,
            // La marca vive aquí: es lo que hace reversible la siembra.
            referencia: MARCA,
            creadoEn: cuando,
          }],
        },
      },
    });

    if (estado !== 'PAGADA' && cliente) {
      const saldo = estado === 'PARCIAL' ? total - round50(total / 2) : total;
      await prisma.cuentaPorCobrar.create({
        data: {
          facturaId: factura.id, terceroId: cliente.id, monto: total, saldo,
          estado: 'PENDIENTE',
          fechaVencimiento: new Date(cuando.getTime() + entre(15, 45) * 86400000),
          creadoEn: cuando,
        },
      });
    }
  }

  // ── Lo que se está acabando ───────────────────────────────────────────────
  for (const { sku, dejar } of SE_ESTAN_ACABANDO) {
    const p = await prisma.producto.findUnique({ where: { sku }, select: { id: true, nombre: true } });
    if (!p) { console.warn(`  · sin SKU ${sku}, se salta`); continue; }
    const saldos = await prisma.saldoInventario.findMany({ where: { productoId: p.id } });
    if (!saldos.length) continue;
    // Todo lo que queda se concentra en la primera bodega; las demás a cero. Es
    // lo que pasa de verdad cuando algo se está acabando: queda en una sede.
    for (const [i, s] of saldos.entries()) {
      await prisma.saldoInventario.update({
        where: { id: s.id },
        data: { cantidad: i === 0 ? dejar : 0 },
      });
    }
    console.log(`  · ${p.nombre}: quedan ${dejar}`);
  }

  const dia = await prisma.factura.aggregate({
    where: { creadoEn: { gte: enBogota(0, 0), lt: new Date(enBogota(0, 0).getTime() + 86400000) }, estado: { not: 'ANULADA' } },
    _count: true, _sum: { total: true },
  });
  console.log(`\nDía sembrado (${AYER}): ${dia._count} facturas, $ ${Number(dia._sum.total ?? 0).toLocaleString('es-CO')}`);
  console.log(`Ticket promedio: $ ${Math.round(Number(dia._sum.total ?? 0) / Math.max(1, dia._count)).toLocaleString('es-CO')}`);
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
