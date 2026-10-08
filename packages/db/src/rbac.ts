/**
 * Catálogo RBAC del sistema (permisos y roles base). Es FUNDACIONAL: todo
 * install —demo o producción— lo necesita. Compartido por seed.ts (demo) y
 * seed-produccion.ts (instalación limpia) para evitar que se desincronicen.
 *
 * Estructura tomada del catálogo de saves: constantes TIPADAS en vez de strings
 * sueltos, una etiqueta legible por permiso (la que se enseña en la UI) y un
 * `area` para agrupar. Las CLAVES siguen siendo las de siempre —cambiarlas
 * obligaría a migrar la tabla `permiso`, todos los `@RequierePermisos` y los JWT
 * ya emitidos— así que lo que se adopta es la forma, no la nomenclatura.
 */

/** Claves de permiso, tipadas. Usar `P.INVENTARIO_LEER` y no el string a pelo. */
export const P = {
  INVENTARIO_LEER: 'inventario.leer',
  INVENTARIO_ESCRIBIR: 'inventario.escribir',
  INVENTARIO_COSTO_LEER: 'inventario.costo.leer',
  COMPRAS_GESTIONAR: 'compras.gestionar',
  POS_VENDER: 'pos.vender',
  POS_DESCUENTO_AUTORIZAR: 'pos.descuento.autorizar',
  COTIZACIONES_CREAR: 'cotizaciones.crear',
  VENTAS_ANULAR: 'ventas.anular',
  CARTERA_GESTIONAR: 'cartera.gestionar',
  CAJAS_OPERAR: 'cajas.operar',
  FINANZAS_CONCILIAR: 'finanzas.conciliar',
  LOGISTICA_GESTIONAR: 'logistica.gestionar',
  SERVICIOS_GESTIONAR: 'servicios.gestionar',
  EMPLEADOS_GESTIONAR: 'empleados.gestionar',
  CONFIG_ADMINISTRAR: 'config.administrar',
  USUARIOS_ADMINISTRAR: 'usuarios.administrar',
  AUDITORIA_LEER: 'auditoria.leer',
  REPORTES_LEER: 'reportes.leer',
  PROMOCIONES_GESTIONAR: 'promociones.gestionar',
} as const;

export type ClavePermiso = (typeof P)[keyof typeof P];

/** Áreas para AGRUPAR permisos y roles en la administración (orden de la UI). */
export const AREAS = ['Inventario', 'Ventas', 'Finanzas', 'Operación', 'Administración'] as const;
export type Area = (typeof AREAS)[number];

export interface PermisoDef {
  clave: ClavePermiso;
  /** Texto corto para la casilla en la UI de roles. */
  etiqueta: string;
  /** Qué habilita exactamente (es lo que se guarda en `permiso.descripcion`). */
  descripcion: string;
  area: Area;
  /**
   * `true` marca la información que NO puede salir del negocio: costos, márgenes,
   * cartera, ventas y auditoría. Ningún rol de cara al público debe llevarlas, y
   * es lo que revisa la prueba de `rbac.spec.ts`.
   */
  interno?: boolean;
}

/** Catálogo completo de permisos del sistema. */
export const ALL_PERMISOS: PermisoDef[] = [
  // ── Inventario ────────────────────────────────────────────────────────────
  { clave: P.INVENTARIO_LEER, etiqueta: 'Ver inventario', descripcion: 'Ver productos, stock y kardex', area: 'Inventario' },
  { clave: P.INVENTARIO_ESCRIBIR, etiqueta: 'Gestionar inventario', descripcion: 'Crear/editar productos y ajustes', area: 'Inventario' },
  { clave: P.INVENTARIO_COSTO_LEER, etiqueta: 'Ver costos y márgenes', descripcion: 'Ver costos y márgenes', area: 'Inventario', interno: true },
  { clave: P.COMPRAS_GESTIONAR, etiqueta: 'Gestionar compras', descripcion: 'Órdenes de compra y recepciones', area: 'Inventario', interno: true },
  { clave: P.PROMOCIONES_GESTIONAR, etiqueta: 'Gestionar promociones', descripcion: 'Crear y administrar promociones', area: 'Inventario' },

  // ── Ventas ────────────────────────────────────────────────────────────────
  { clave: P.POS_VENDER, etiqueta: 'Operar el POS', descripcion: 'Operar el POS y facturar', area: 'Ventas' },
  { clave: P.POS_DESCUENTO_AUTORIZAR, etiqueta: 'Autorizar descuentos', descripcion: 'Autorizar descuentos por encima del límite', area: 'Ventas' },
  {
    clave: P.COTIZACIONES_CREAR,
    etiqueta: 'Crear cotizaciones',
    descripcion: 'Armar cotizaciones y emitirlas en PDF',
    area: 'Ventas',
    // NO es interno a propósito: es el único permiso de escritura que puede tener
    // alguien de fuera, porque una cotización no compromete stock ni dinero.
  },
  { clave: P.VENTAS_ANULAR, etiqueta: 'Anular ventas', descripcion: 'Anular facturas no legalizadas ante la DIAN', area: 'Ventas', interno: true },

  // ── Finanzas ──────────────────────────────────────────────────────────────
  { clave: P.CARTERA_GESTIONAR, etiqueta: 'Gestionar cartera', descripcion: 'Cartera, recibos y abonos', area: 'Finanzas', interno: true },
  { clave: P.CAJAS_OPERAR, etiqueta: 'Operar cajas', descripcion: 'Abrir/cerrar turnos y arqueos', area: 'Finanzas', interno: true },
  { clave: P.FINANZAS_CONCILIAR, etiqueta: 'Conciliar bancos', descripcion: 'Conciliación bancaria (cruzar el extracto con el ERP)', area: 'Finanzas', interno: true },
  { clave: P.REPORTES_LEER, etiqueta: 'Ver reportes', descripcion: 'Ver reportes y analítica', area: 'Finanzas', interno: true },

  // ── Operación ─────────────────────────────────────────────────────────────
  { clave: P.LOGISTICA_GESTIONAR, etiqueta: 'Gestionar logística', descripcion: 'Rutas y despachos', area: 'Operación' },
  { clave: P.SERVICIOS_GESTIONAR, etiqueta: 'Gestionar servicios', descripcion: 'Órdenes de servicio técnico', area: 'Operación' },
  { clave: P.EMPLEADOS_GESTIONAR, etiqueta: 'Gestionar empleados', descripcion: 'Maestro de empleados y asistencia', area: 'Operación', interno: true },

  // ── Administración ────────────────────────────────────────────────────────
  { clave: P.CONFIG_ADMINISTRAR, etiqueta: 'Configurar la empresa', descripcion: 'Configuración de empresa y fiscal', area: 'Administración', interno: true },
  { clave: P.USUARIOS_ADMINISTRAR, etiqueta: 'Administrar usuarios', descripcion: 'Usuarios, roles y permisos', area: 'Administración', interno: true },
  { clave: P.AUDITORIA_LEER, etiqueta: 'Consultar auditoría', descripcion: 'Consultar auditoría', area: 'Administración', interno: true },
];

export interface RolDef {
  /** Nombre del rol; es la clave única en la tabla `rol`. */
  nombre: string;
  descripcion: string;
  area: Area;
  permisos: ClavePermiso[];
  /**
   * Rol de cara al PÚBLICO: se lo puede llevar alguien que no es del negocio
   * (hoy, quien escribe al WhatsApp sin estar vinculado). No puede contener
   * permisos marcados `interno`.
   */
  externo?: boolean;
}

/** Roles base del ERP. Cada uno empaqueta permisos y vive en un área. */
export const ALL_ROLES: RolDef[] = [
  {
    nombre: 'ADMIN',
    descripcion: 'Acceso total al sistema',
    area: 'Administración',
    permisos: ALL_PERMISOS.map((p) => p.clave),
  },
  {
    nombre: 'CAJERO',
    descripcion: 'Opera el POS y su turno de caja; sin costos ni márgenes',
    area: 'Ventas',
    permisos: [P.POS_VENDER, P.INVENTARIO_LEER, P.CAJAS_OPERAR],
  },
  {
    nombre: 'VENDEDOR',
    descripcion: 'Vende, cotiza y gestiona la cartera de sus clientes',
    area: 'Ventas',
    permisos: [P.POS_VENDER, P.INVENTARIO_LEER, P.CARTERA_GESTIONAR, P.COTIZACIONES_CREAR],
  },
  {
    nombre: 'BODEGUERO',
    descripcion: 'Mueve inventario y recibe compras',
    area: 'Inventario',
    permisos: [P.INVENTARIO_LEER, P.INVENTARIO_ESCRIBIR, P.COMPRAS_GESTIONAR],
  },
  {
    // Quien escribe al WhatsApp de la ferretería sin ser del equipo. Consulta el
    // catálogo y pide su cotización; nada más. Antes el bot atendía a estos
    // números con `reportes.leer` y `cartera.gestionar`, así que cualquiera que
    // supiera el número podía preguntar «¿quién me debe?» y recibir la lista de
    // deudores con nombre y saldo. De ahí que este rol exista.
    nombre: 'CLIENTE',
    descripcion: 'Público: consulta catálogo, precios y disponibilidad, y pide cotización',
    area: 'Ventas',
    externo: true,
    permisos: [P.INVENTARIO_LEER, P.COTIZACIONES_CREAR],
  },
];

/** Permisos de un rol por nombre (vacío si no existe). */
export function permisosDelRol(nombre: string): ClavePermiso[] {
  return ALL_ROLES.find((r) => r.nombre === nombre)?.permisos ?? [];
}

/** Lookup rápido clave → definición. */
export const PERMISO_POR_CLAVE: Record<string, PermisoDef> = Object.fromEntries(
  ALL_PERMISOS.map((p) => [p.clave, p]),
);

/** Claves que NO pueden salir del negocio. */
export const PERMISOS_INTERNOS: ClavePermiso[] = ALL_PERMISOS.filter((p) => p.interno).map((p) => p.clave);

// ── Vistas retrocompatibles ─────────────────────────────────────────────────
// Los dos seeds consumen estas dos formas desde el principio. Se derivan del
// catálogo para que no haya dos fuentes de verdad que puedan discrepar.

/** Catálogo de permisos del sistema (clave → descripción). */
export const PERMISOS: Record<string, string> = Object.fromEntries(
  ALL_PERMISOS.map((p) => [p.clave, p.descripcion]),
);

/** Roles base → permisos. */
export const ROLES: Record<string, string[]> = Object.fromEntries(
  ALL_ROLES.map((r) => [r.nombre, r.permisos as string[]]),
);
