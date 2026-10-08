/**
 * Muestra qué ve cada rol en el menú. No es un adorno: el sidebar se arma en el
 * cliente, así que sin esto la única forma de comprobar el filtrado por rol
 * sería entrar a mano con cada usuario.
 *
 *   npx tsx scripts/verificar-nav-por-rol.ts
 */
import { navSections, visibleSections } from '../src/lib/nav';

/** Espejo de packages/db/prisma/rbac.ts. ADMIN es superusuario. */
const ROLES: Record<string, string[] | null> = {
  ADMIN: null,
  CAJERO: ['pos.vender', 'inventario.leer', 'cajas.operar'],
  BODEGUERO: ['inventario.leer', 'inventario.escribir', 'compras.gestionar'],
  VENDEDOR: ['pos.vender', 'inventario.leer', 'cartera.gestionar'],
};

for (const [rol, permisos] of Object.entries(ROLES)) {
  const check = (perm?: string | string[]) => {
    if (permisos === null) return true;
    if (!perm) return true;
    return (Array.isArray(perm) ? perm : [perm]).some((p) => permisos.includes(p));
  };
  const secciones = visibleSections(navSections, check);
  const destinos = secciones.flatMap((s) => s.items);
  console.log(`\n=== ${rol} — ${secciones.length} secciones, ${destinos.length} destinos ===`);
  for (const s of secciones) {
    console.log(`  ${s.title || '(portada)'}`);
    for (const m of s.items) console.log(`      ${m.label}  →  ${m.href}`);
  }
}
