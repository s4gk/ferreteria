import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { PERMISOS, ROLES } from './rbac';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seed: configuración de empresa...');
  await prisma.configuracionEmpresa.upsert({
    where: { id: 'singleton' },
    update: {},
    create: {
      id: 'singleton',
      razonSocial: 'Ferretería Demo S.A.S.',
      nit: '900123456',
      dv: '7',
      redondeoCop: 50,
      feAdapter: 'mock',
      feAmbiente: 'habilitacion',
      fletesAlCosto: true,
      descuentosAlCosto: true,
    },
  });

  console.log('🌱 Seed: permisos y roles...');
  for (const [clave, descripcion] of Object.entries(PERMISOS)) {
    await prisma.permiso.upsert({ where: { clave }, update: { descripcion }, create: { clave, descripcion } });
  }
  for (const [nombre, claves] of Object.entries(ROLES)) {
    const rol = await prisma.rol.upsert({ where: { nombre }, update: {}, create: { nombre } });
    for (const clave of claves) {
      const permiso = await prisma.permiso.findUnique({ where: { clave } });
      if (permiso) {
        await prisma.rolPermiso.upsert({
          where: { rolId_permisoId: { rolId: rol.id, permisoId: permiso.id } },
          update: {},
          create: { rolId: rol.id, permisoId: permiso.id },
        });
      }
    }
  }

  console.log('🌱 Seed: usuario admin...');
  const adminRol = await prisma.rol.findUnique({ where: { nombre: 'ADMIN' } });
  const passwordHash = await argon2.hash('admin1234');
  const admin = await prisma.usuario.upsert({
    where: { email: 'admin@ferreteria.local' },
    update: {},
    create: { email: 'admin@ferreteria.local', nombre: 'Administrador', passwordHash },
  });
  if (adminRol) {
    await prisma.usuarioRol.upsert({
      where: { usuarioId_rolId: { usuarioId: admin.id, rolId: adminRol.id } },
      update: {},
      create: { usuarioId: admin.id, rolId: adminRol.id },
    });
  }

  console.log('🌱 Seed: bodegas...');
  const bodegasData = [
    { codigo: 'YOP', nombre: 'Yopal', ciudad: 'Yopal', esPrincipal: true },
    { codigo: 'VIL', nombre: 'Villanueva', ciudad: 'Villanueva' },
    { codigo: 'MON', nombre: 'Monterrey', ciudad: 'Monterrey' },
  ];
  for (const b of bodegasData) {
    await prisma.bodega.upsert({ where: { codigo: b.codigo }, update: {}, create: b });
  }
  const bodegaPrincipal = await prisma.bodega.findUnique({ where: { codigo: 'YOP' } });

  console.log('🌱 Seed: unidades de medida...');
  const udmsData = [
    { codigo: 'UND', nombre: 'Unidad' },
    { codigo: 'CAJA', nombre: 'Caja' },
    { codigo: 'KG', nombre: 'Kilogramo' },
    { codigo: 'MT', nombre: 'Metro' },
  ];
  for (const u of udmsData) {
    await prisma.unidadMedida.upsert({ where: { codigo: u.codigo }, update: {}, create: u });
  }
  const und = await prisma.unidadMedida.findUnique({ where: { codigo: 'UND' } });
  const caja = await prisma.unidadMedida.findUnique({ where: { codigo: 'CAJA' } });

  console.log('🌱 Seed: listas de precio...');
  const listaGeneral = await prisma.listaPrecio.upsert({
    where: { nombre: 'General' },
    update: {},
    create: { nombre: 'General', esDefault: true },
  });
  for (const nombre of ['Mayorista', 'Contratista']) {
    await prisma.listaPrecio.upsert({ where: { nombre }, update: {}, create: { nombre } });
  }

  console.log('🌱 Seed: impuestos...');
  await prisma.impuesto.upsert({
    where: { id: 'iva-19' },
    update: {},
    create: { id: 'iva-19', nombre: 'IVA 19%', tipo: 'IVA', tarifa: 0.19 },
  });
  await prisma.impuesto.upsert({
    where: { id: 'iva-0' },
    update: {},
    create: { id: 'iva-0', nombre: 'IVA 0% (excluido/exento)', tipo: 'IVA', tarifa: 0 },
  });

  console.log('🌱 Seed: producto demo (multi-UDM 1 caja = 12 und)...');
  if (und && caja && listaGeneral && bodegaPrincipal) {
    const prod = await prisma.producto.upsert({
      where: { sku: 'TORN-1/4' },
      update: {},
      create: {
        sku: 'TORN-1/4',
        nombre: 'Tornillo 1/4"',
        descripcion: 'Tornillo de acero 1/4 pulgada',
        costoPromedio: 80,
        stockMinimo: 100,
        udms: {
          create: [
            { udmId: und.id, factor: 1, esBase: true },
            { udmId: caja.id, factor: 12, esBase: false },
          ],
        },
        precios: {
          create: [{ listaId: listaGeneral.id, udmId: und.id, precio: 150 }],
        },
      },
    });
    // Stock inicial vía kardex (append-only) + proyección de saldo
    const existeMov = await prisma.movimientoInventario.findFirst({
      where: { productoId: prod.id, refTipo: 'SEED' },
    });
    if (!existeMov) {
      await prisma.movimientoInventario.create({
        data: {
          productoId: prod.id,
          bodegaId: bodegaPrincipal.id,
          tipo: 'ENTRADA',
          cantidad: 1000,
          costoUnitario: 80,
          refTipo: 'SEED',
          nota: 'Stock inicial de demostración',
        },
      });
      await prisma.saldoInventario.upsert({
        where: { productoId_bodegaId: { productoId: prod.id, bodegaId: bodegaPrincipal.id } },
        update: { cantidad: 1000, costoPromedio: 80 },
        create: { productoId: prod.id, bodegaId: bodegaPrincipal.id, cantidad: 1000, costoPromedio: 80 },
      });
    }
  }

  console.log('🌱 Seed: resolución de numeración DIAN (demo)...');
  await prisma.resolucionNumeracion.upsert({
    where: { id: 'res-demo' },
    update: {},
    create: {
      id: 'res-demo',
      prefijo: 'FE',
      numeroInicial: 1,
      numeroFinal: 100000,
      numeroActual: 0,
      vigenteDesde: new Date('2026-01-01'),
      vigenteHasta: new Date('2027-12-31'),
      resolucionDian: '18760000000000',
      puntoVenta: 'YOP',
    },
  });

  console.log('✅ Seed completado.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
