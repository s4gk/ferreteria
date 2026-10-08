import { randomBytes } from 'node:crypto';
import { PrismaClient, TipoImpuesto } from '@prisma/client';
import * as argon2 from 'argon2';
import { PERMISOS, ROLES } from './rbac';

/**
 * SEED DE INSTALACIÓN (producción) — arranca un cliente NUEVO desde cero.
 *
 * A diferencia de `seed.ts` (demo), NO crea datos de prueba: sin bodegas de
 * ejemplo, sin productos demo, sin resolución DIAN falsa, sin claves débiles.
 * Solo siembra lo FUNDACIONAL que todo install necesita:
 *   - Permisos y roles (RBAC).
 *   - Unidades de medida base e impuestos de IVA estándar.
 *   - Lista de precios "General" por defecto.
 *   - La configuración de empresa (desde variables de entorno).
 *   - Un usuario administrador con contraseña FUERTE (generada o de env).
 *
 * Las sedes/bodegas, cajas, productos, precios y la resolución de numeración
 * DIAN real las crea el operador desde la aplicación (son datos del cliente).
 *
 * Idempotente: re-ejecutar no pisa la contraseña del admin ni duplica nada.
 *
 * Uso:
 *   EMPRESA_RAZON_SOCIAL="Ferretería X SAS" EMPRESA_NIT=900123456 EMPRESA_DV=7 \
 *   ADMIN_EMAIL=admin@cliente.com [ADMIN_PASSWORD=...] \
 *   DATABASE_URL=postgres://... npx tsx prisma/seed-produccion.ts
 */
const prisma = new PrismaClient();

const env = (k: string, d?: string) => process.env[k]?.trim() || d;

/** Genera una contraseña fuerte legible (base64url, ~22 chars). */
function generarPassword(): string {
  return randomBytes(16).toString('base64url');
}

async function main() {
  const razonSocial = env('EMPRESA_RAZON_SOCIAL', 'CONFIGURAR — Razón Social')!;
  const nit = env('EMPRESA_NIT', 'CONFIGURAR')!;
  const dv = env('EMPRESA_DV');
  const adminEmail = env('ADMIN_EMAIL', 'admin@ferreteria.local')!;
  const feAdapter = env('FE_ADAPTER', 'mock')!;
  const feAmbiente = env('FE_DIAN_AMBIENTE', 'habilitacion')!;

  const avisos: string[] = [];
  if (nit === 'CONFIGURAR') avisos.push('EMPRESA_NIT no definido — configura el NIT real antes de facturar.');
  if (razonSocial.startsWith('CONFIGURAR')) avisos.push('EMPRESA_RAZON_SOCIAL no definido.');
  if (feAdapter === 'mock') avisos.push('FE_ADAPTER=mock — la facturación DIAN es SIMULADA (aún no apta para producción).');

  console.log('🏭 Instalación de producción…');

  // ── RBAC ────────────────────────────────────────────────────────────────
  console.log('  · Permisos y roles…');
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

  // ── Catálogos base (fundacionales para operar) ────────────────────────────
  console.log('  · Unidades de medida base…');
  for (const u of [
    { codigo: 'UND', nombre: 'Unidad' },
    { codigo: 'CAJA', nombre: 'Caja' },
    { codigo: 'KG', nombre: 'Kilogramo' },
    { codigo: 'MT', nombre: 'Metro' },
  ]) {
    await prisma.unidadMedida.upsert({ where: { codigo: u.codigo }, update: {}, create: u });
  }

  console.log('  · Impuestos de IVA…');
  await prisma.impuesto.upsert({
    where: { id: 'iva-19' },
    update: {},
    create: { id: 'iva-19', nombre: 'IVA 19%', tipo: 'IVA', tarifa: 0.19 },
  });
  await prisma.impuesto.upsert({
    where: { id: 'iva-5' },
    update: {},
    create: { id: 'iva-5', nombre: 'IVA 5%', tipo: 'IVA', tarifa: 0.05 },
  });
  await prisma.impuesto.upsert({
    where: { id: 'iva-0' },
    update: {},
    create: { id: 'iva-0', nombre: 'IVA 0% (exento/excluido)', tipo: 'IVA', tarifa: 0 },
  });

  console.log('  · Lista de precios por defecto…');
  await prisma.listaPrecio.upsert({
    where: { nombre: 'General' },
    update: {},
    create: { nombre: 'General', esDefault: true },
  });

  /*
    Catálogo de retenciones que el CLIENTE nos practica. Se siembran los tres
    conceptos de siempre en una ferretería que le vende a empresas, pero
    TODOS INACTIVOS y sin UVT: las tarifas y las bases las confirma el
    contador de cada negocio, y un concepto encendido con una tarifa que
    nadie revisó descuadraría todas las facturas desde el primer día.

    Mientras estén inactivos el sistema factura como si no existieran
    (retención en cero), que es exactamente el comportamiento anterior.
  */
  console.log('  · Conceptos de retención (inactivos, a confirmar con el contador)…');
  const CONCEPTOS = [
    {
      tipo: TipoImpuesto.RETEFUENTE,
      nombre: 'Retefuente compras generales (declarante)',
      codigoDian: '365',
      tarifa: '0.0250',
      baseUvt: '27',
      cuentaPuc: '236540',
    },
    {
      tipo: TipoImpuesto.RETEIVA,
      nombre: 'ReteIVA (15 % del IVA facturado)',
      tarifa: '0.1500',
      baseUvt: '27',
      cuentaPuc: '236675',
    },
    {
      tipo: TipoImpuesto.RETEICA,
      nombre: 'ReteICA municipal',
      tarifa: '0.0060',
      baseUvt: '0',
      cuentaPuc: '236805',
    },
  ];
  for (const c of CONCEPTOS) {
    const existe = await prisma.conceptoRetencion.findFirst({ where: { nombre: c.nombre } });
    if (!existe) await prisma.conceptoRetencion.create({ data: { ...c, activo: false } });
  }
  avisos.push(
    'Retenciones: hay 3 conceptos sembrados INACTIVOS y sin UVT. Confirma tarifas con el contador y actívalos en Administración › Retenciones antes de facturarle a empresas.',
  );

  // Producto de SERVICIO con el que se factura la mano de obra del taller.
  // No es catálogo de demo: sin él, una orden de servicio no se puede cobrar
  // (la mano de obra necesita una línea de factura y toda línea lleva producto).
  console.log('  · Producto de servicio (mano de obra de taller)…');
  const und = await prisma.unidadMedida.findUnique({ where: { codigo: 'UND' } });
  if (und) {
    const manoObra = await prisma.producto.upsert({
      where: { sku: 'SERV-MO' },
      update: {},
      create: {
        sku: 'SERV-MO',
        nombre: 'Mano de obra de taller',
        descripcion: 'Servicio técnico. Se factura por hora; no tiene existencias.',
        esServicio: true,
        clasificacionIva: 'GRAVADO_19',
      },
    });
    await prisma.productoUdm.upsert({
      where: { productoId_udmId: { productoId: manoObra.id, udmId: und.id } },
      update: {},
      create: { productoId: manoObra.id, udmId: und.id, factor: 1, esBase: true },
    });
  }

  // ── Configuración de empresa (del cliente) ────────────────────────────────
  console.log('  · Configuración de empresa…');
  await prisma.configuracionEmpresa.upsert({
    where: { id: 'singleton' },
    update: { razonSocial, nit, dv, feAdapter, feAmbiente },
    create: {
      id: 'singleton',
      razonSocial,
      nit,
      dv,
      direccion: env('EMPRESA_DIRECCION'),
      telefono: env('EMPRESA_TELEFONO'),
      email: env('EMPRESA_EMAIL'),
      redondeoCop: 50,
      feAdapter,
      feAmbiente,
    },
  });

  // ── Usuario administrador (clave fuerte) ──────────────────────────────────
  console.log('  · Usuario administrador…');
  const adminRol = await prisma.rol.findUnique({ where: { nombre: 'ADMIN' } });
  const existente = await prisma.usuario.findUnique({ where: { email: adminEmail } });

  let passwordGenerada: string | null = null;
  if (!existente) {
    const password = env('ADMIN_PASSWORD') ?? (passwordGenerada = generarPassword());
    if (password.length < 12) throw new Error('ADMIN_PASSWORD debe tener al menos 12 caracteres.');
    const passwordHash = await argon2.hash(password);
    const admin = await prisma.usuario.create({
      // Provisional a propósito: quien instala ve la clave una vez, y el
      // administrador está obligado a cambiarla en su primer ingreso.
      data: { email: adminEmail, nombre: 'Administrador', passwordHash, debeCambiarPassword: true },
    });
    if (adminRol) {
      await prisma.usuarioRol.create({ data: { usuarioId: admin.id, rolId: adminRol.id } });
    }
  } else {
    avisos.push(`El usuario ${adminEmail} ya existía — no se tocó su contraseña.`);
  }

  // ── Resumen ───────────────────────────────────────────────────────────────
  console.log('\n✅ Instalación completada.');
  console.log(`   Empresa:  ${razonSocial} (NIT ${nit}${dv ? '-' + dv : ''})`);
  console.log(`   Admin:    ${adminEmail}`);
  if (passwordGenerada) {
    console.log('\n   ⚠️  CONTRASEÑA DEL ADMIN (se muestra UNA sola vez, cámbiala al entrar):');
    console.log(`       ${passwordGenerada}\n`);
  }
  if (avisos.length) {
    console.log('   Avisos:');
    for (const a of avisos) console.log(`     - ${a}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
