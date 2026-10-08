import { ALL_PERMISOS, ALL_ROLES, P, PERMISOS, PERMISOS_INTERNOS, permisosDelRol, ROLES } from '@ferreteria/db';

/**
 * El catálogo RBAC es la frontera entre lo que ve el negocio y lo que ve quien
 * escribe al WhatsApp desde la calle. Estas pruebas fijan esa frontera: si
 * alguien añade un permiso interno al rol CLIENTE —o inventa una clave que no
 * existe— falla aquí y no en producción, con la cartera saliendo por el chat.
 */
describe('catálogo RBAC', () => {
  it('no tiene claves de permiso repetidas', () => {
    const claves = ALL_PERMISOS.map((p) => p.clave);
    expect(new Set(claves).size).toBe(claves.length);
  });

  it('todo rol usa claves que existen en el catálogo', () => {
    const conocidas = new Set(ALL_PERMISOS.map((p) => p.clave));
    for (const rol of ALL_ROLES) {
      for (const clave of rol.permisos) {
        expect({ rol: rol.nombre, clave, existe: conocidas.has(clave) }).toEqual({
          rol: rol.nombre,
          clave,
          existe: true,
        });
      }
    }
  });

  it('ningún rol externo lleva permisos internos', () => {
    const internos = new Set<string>(PERMISOS_INTERNOS);
    for (const rol of ALL_ROLES.filter((r) => r.externo)) {
      const fugas = rol.permisos.filter((c) => internos.has(c));
      expect({ rol: rol.nombre, fugas }).toEqual({ rol: rol.nombre, fugas: [] });
    }
  });

  it('CLIENTE solo consulta catálogo y cotiza', () => {
    expect(permisosDelRol('CLIENTE').sort()).toEqual([P.COTIZACIONES_CREAR, P.INVENTARIO_LEER].sort());
  });

  it('la cartera y los reportes son internos', () => {
    // Son los dos que el modo invitado repartía de más antes de existir CLIENTE.
    expect(PERMISOS_INTERNOS).toContain(P.CARTERA_GESTIONAR);
    expect(PERMISOS_INTERNOS).toContain(P.REPORTES_LEER);
  });

  it('ADMIN lo lleva todo', () => {
    expect(permisosDelRol('ADMIN').sort()).toEqual(ALL_PERMISOS.map((p) => p.clave).sort());
  });

  it('las vistas que consumen los seeds se derivan del catálogo', () => {
    expect(Object.keys(PERMISOS).sort()).toEqual(ALL_PERMISOS.map((p) => p.clave).sort());
    expect(Object.keys(ROLES).sort()).toEqual(ALL_ROLES.map((r) => r.nombre).sort());
  });
});
