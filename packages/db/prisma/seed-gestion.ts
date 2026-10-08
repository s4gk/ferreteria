/**
 * Seed de gestión (datos de demostración) para ver los módulos con contenido
 * real: terceros, empleados, listas de precio, órdenes de compra, facturas
 * (+líneas, pagos y cartera), cajas/turnos/sangrías y resoluciones DIAN.
 * Idempotente por claves únicas o por guarda de conteo.
 *
 * Ejecutar:  cd packages/db && DATABASE_URL=...5433... npx tsx prisma/seed-gestion.ts
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const round50 = (n: number) => Math.round(n / 50) * 50;
const daysFromNow = (d: number) => new Date(Date.now() + d * 86400000);

async function main() {
  console.log('🌱 Seed gestión…');

  const bodegaYopal = await prisma.bodega.findUnique({ where: { codigo: 'YOP' } });
  const und = await prisma.unidadMedida.findUnique({ where: { codigo: 'UND' } });
  const admin = await prisma.usuario.findUnique({ where: { email: 'admin@ferreteria.local' } });
  if (!bodegaYopal || !und || !admin) throw new Error('Falta seed base (bodega/udm/admin)');

  // ── Listas de precio ──
  for (const nombre of ['Mayorista', 'Contratista']) {
    await prisma.listaPrecio.upsert({ where: { nombre }, update: {}, create: { nombre } });
  }
  const listaGeneral = await prisma.listaPrecio.findFirst({ where: { esDefault: true } });

  // ── Terceros ──
  const terceros = [
    { tipoDocumento: 'NIT', documento: '900123456', dv: '7', nombre: 'Construcciones Llano SAS', esCliente: true, telefono: '3205551212', ciudad: 'Yopal', responsableIva: true, limiteCredito: 5000000 },
    { tipoDocumento: 'NIT', documento: '901222333', dv: '4', nombre: 'Obras Civiles del Casanare', esCliente: true, telefono: '3104447788', ciudad: 'Aguazul', responsableIva: true, limiteCredito: 8000000 },
    { tipoDocumento: 'NIT', documento: '830456789', dv: '1', nombre: 'Ferreservicios Yopal', esCliente: true, telefono: '8 635 7788', ciudad: 'Yopal', responsableIva: true, limiteCredito: 3000000 },
    { tipoDocumento: 'CC', documento: '74123456', nombre: 'Juan Pérez', esCliente: true, telefono: '3112223344', ciudad: 'Yopal' },
    { tipoDocumento: 'CC', documento: '40556677', nombre: 'María Gómez', esCliente: true, telefono: '3009998877', ciudad: 'Villanueva' },
    { tipoDocumento: 'NIT', documento: '892300011', dv: '2', nombre: 'Alcaldía de Aguazul', esCliente: true, telefono: '8 638 0000', ciudad: 'Aguazul', responsableIva: true, limiteCredito: 20000000 },
    { tipoDocumento: 'NIT', documento: '830111222', dv: '9', nombre: 'Distribuidora Ferretera Andina', esProveedor: true, telefono: '601 444 8899', ciudad: 'Bogotá', responsableIva: true },
    { tipoDocumento: 'NIT', documento: '891234567', dv: '0', nombre: 'Cementos del Llano', esProveedor: true, telefono: '8 635 1100', ciudad: 'Yopal', responsableIva: true },
    { tipoDocumento: 'NIT', documento: '900998877', dv: '3', nombre: 'Importadora Eléctrica SAS', esProveedor: true, telefono: '604 555 2211', ciudad: 'Medellín', responsableIva: true },
    { tipoDocumento: 'CC', documento: '79555444', nombre: 'Transportes López', esProveedor: true, telefono: '3155556666', ciudad: 'Yopal' },
  ];
  for (const t of terceros) {
    await prisma.tercero.upsert({
      where: { tipoDocumento_documento: { tipoDocumento: t.tipoDocumento, documento: t.documento } },
      update: {},
      create: {
        ...t,
        listaPrecioId: t.esCliente && listaGeneral ? listaGeneral.id : undefined,
      },
    });
  }
  const clientes = await prisma.tercero.findMany({ where: { esCliente: true } });
  const proveedores = await prisma.tercero.findMany({ where: { esProveedor: true } });

  // ── Empleados ──
  const empleados = [
    { documento: '1118540021', nombre: 'Laura Martínez', cargo: 'Cajera', telefono: '3201112233', fechaIngreso: new Date('2024-02-01') },
    { documento: '74250011', nombre: 'Andrés Rodríguez', cargo: 'Jefe de bodega', telefono: '3102223344', fechaIngreso: new Date('2023-08-15') },
    { documento: '1118550099', nombre: 'Sofía Patiño', cargo: 'Vendedora', telefono: '3003334455', fechaIngreso: new Date('2025-01-10') },
    { documento: '79880022', nombre: 'Camilo Vargas', cargo: 'Técnico de servicio', telefono: '3114445566', fechaIngreso: new Date('2024-06-03') },
    { documento: '74660033', nombre: 'Pedro Gómez', cargo: 'Conductor', telefono: '3155556677', fechaIngreso: new Date('2023-11-20') },
    { documento: '1120110044', nombre: 'Diana Torres', cargo: 'Contadora', telefono: '3206667788', fechaIngreso: new Date('2024-03-01') },
    { documento: '74990055', nombre: 'Luis Tovar', cargo: 'Auxiliar logístico', telefono: '3127778899', fechaIngreso: new Date('2025-02-17') },
    { documento: '1118990066', nombre: 'Carolina Ruiz', cargo: 'Vendedora', telefono: '3018889900', fechaIngreso: new Date('2024-09-05') },
  ];
  for (const e of empleados) {
    await prisma.empleado.upsert({ where: { documento: e.documento }, update: {}, create: e });
  }

  const productos = await prisma.producto.findMany({ include: { udms: true } });
  const udmBaseId = (p: (typeof productos)[number]) => p.udms.find((u) => u.esBase)?.udmId ?? und.id;

  // ── Órdenes de compra ──
  if ((await prisma.ordenCompra.count()) === 0 && productos.length) {
    const estados = ['PARCIAL', 'RECIBIDA', 'EMITIDA', 'BORRADOR'] as const;
    for (let i = 0; i < 4; i++) {
      const prov = proveedores[i % proveedores.length];
      const lineas = productos.slice(i * 2, i * 2 + 3).map((p) => {
        const cantidad = 20 + i * 5;
        const costo = Number(p.costoPromedio) || 1000;
        return { productoId: p.id, udmId: udmBaseId(p), cantidad, costoUnitario: costo, total: cantidad * costo };
      });
      const total = lineas.reduce((a, l) => a + l.total, 0);
      await prisma.ordenCompra.create({
        data: {
          numero: `OC-${(310 + i).toString().padStart(4, '0')}`,
          proveedorId: prov.id,
          bodegaId: bodegaYopal.id,
          estado: estados[i],
          total,
          lineas: { create: lineas.map((l) => ({ productoId: l.productoId, udmId: l.udmId, cantidad: l.cantidad, costoUnitario: l.costoUnitario, cantidadRecibida: estados[i] === 'RECIBIDA' ? l.cantidad : estados[i] === 'PARCIAL' ? Math.floor(l.cantidad / 2) : 0 })) },
        },
      });
    }
  }

  // ── Facturas (+ líneas, pagos y cartera) ──
  if ((await prisma.factura.count()) === 0 && productos.length) {
    const setups = [
      { cliente: clientes[0], estado: 'CREDITO' as const, metodo: 'CREDITO' as const, venceDias: 5, n: 3 },
      { cliente: null, estado: 'PAGADA' as const, metodo: 'EFECTIVO' as const, venceDias: 0, n: 2 },
      { cliente: clientes[1], estado: 'CREDITO' as const, metodo: 'CREDITO' as const, venceDias: -8, n: 4 },
      { cliente: clientes[3], estado: 'PAGADA' as const, metodo: 'TRANSFERENCIA' as const, venceDias: 0, n: 2 },
      { cliente: clientes[2], estado: 'PARCIAL' as const, metodo: 'EFECTIVO' as const, venceDias: 10, n: 3 },
      { cliente: null, estado: 'PAGADA' as const, metodo: 'DATAFONO' as const, venceDias: 0, n: 1 },
    ];
    let idx = 0;
    for (const s of setups) {
      const seleccion = productos.slice(idx, idx + s.n);
      idx = (idx + s.n) % Math.max(1, productos.length - s.n);
      let subtotal = 0, impuesto = 0;
      const lineas = seleccion.map((p) => {
        const cantidad = 1 + (idx % 4);
        const precio = round50((Number(p.costoPromedio) || 1000) * 1.45);
        const sub = precio * cantidad;
        subtotal += sub;
        impuesto += Math.round(sub * 0.19);
        return { productoId: p.id, udmId: udmBaseId(p), cantidad, cantidadBase: cantidad, precioUnitario: precio, subtotal: sub, costoUnitario: Number(p.costoPromedio) || 0 };
      });
      const total = subtotal + impuesto;
      const factura = await prisma.factura.create({
        data: {
          bodegaId: bodegaYopal.id,
          terceroId: s.cliente?.id,
          vendedorId: admin.id,
          estado: s.estado,
          subtotal, impuestoTotal: impuesto, total,
          lineas: { create: lineas },
          pagos: { create: [{ metodo: s.metodo, monto: s.estado === 'PARCIAL' ? round50(total / 2) : total }] },
        },
      });
      if ((s.estado === 'CREDITO' || s.estado === 'PARCIAL') && s.cliente) {
        const saldo = s.estado === 'PARCIAL' ? total - round50(total / 2) : total;
        await prisma.cuentaPorCobrar.create({
          data: { facturaId: factura.id, terceroId: s.cliente.id, monto: total, saldo, estado: 'PENDIENTE', fechaVencimiento: daysFromNow(s.venceDias) },
        });
      }
    }
  }

  // ── Cajas, turnos y sangrías ──
  if ((await prisma.caja.count()) === 0) {
    const caja1 = await prisma.caja.create({ data: { nombre: 'Caja 1 · Yopal', bodegaId: bodegaYopal.id, fondoBase: 200000 } });
    const caja2 = await prisma.caja.create({ data: { nombre: 'Caja 2 · Yopal', bodegaId: bodegaYopal.id, fondoBase: 200000 } });
    const turno1 = await prisma.turnoCaja.create({ data: { cajaId: caja1.id, cajeroId: admin.id, estado: 'ABIERTO', fondoInicial: 200000 } });
    await prisma.turnoCaja.create({ data: { cajaId: caja2.id, cajeroId: admin.id, estado: 'ABIERTO', fondoInicial: 200000 } });
    await prisma.sangria.create({ data: { turnoCajaId: turno1.id, monto: 1000000, categoria: 'Traslado a banco', justificacion: 'Consignación parcial del día' } });
    await prisma.sangria.create({ data: { turnoCajaId: turno1.id, monto: 50000, categoria: 'Gasto menor', justificacion: 'Pago domicilio mensajería' } });
  }

  // ── Resoluciones DIAN ──
  if ((await prisma.resolucionNumeracion.count()) === 0) {
    await prisma.resolucionNumeracion.create({ data: { prefijo: 'FV', numeroInicial: 1, numeroFinal: 5000, numeroActual: 3021, resolucionDian: '18764000001234', puntoVenta: 'Yopal', vigenteDesde: new Date('2026-01-01'), vigenteHasta: new Date('2027-01-01') } });
    await prisma.resolucionNumeracion.create({ data: { prefijo: 'NC', numeroInicial: 1, numeroFinal: 1000, numeroActual: 44, resolucionDian: '18764000001100', puntoVenta: 'Yopal', vigenteDesde: new Date('2026-01-01'), vigenteHasta: new Date('2027-01-01') } });
  }

  const counts = {
    terceros: await prisma.tercero.count(),
    empleados: await prisma.empleado.count(),
    ordenesCompra: await prisma.ordenCompra.count(),
    facturas: await prisma.factura.count(),
    cajas: await prisma.caja.count(),
    cxc: await prisma.cuentaPorCobrar.count(),
    resoluciones: await prisma.resolucionNumeracion.count(),
  };
  console.log('✅ Seed gestión:', JSON.stringify(counts));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
