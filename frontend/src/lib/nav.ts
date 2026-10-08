export type NavItem = {
  icon: string;
  label: string;
  href: string;
  badge?: string;
  badgeKind?: "muted" | "ai";
  iconClass?: string;
  /** Permiso(s) requeridos para ver el ítem. Omitido = visible a cualquier sesión. */
  perm?: string | string[];
  /** Pantalla todavía sin lógica real (ver MOSTRAR_MUESTRAS). */
  muestra?: boolean;
};

export type NavSection = {
  title: string;
  /** Icono del grupo; alimenta las tarjetas del Panel. */
  icon: string;
  items: NavItem[];
  defaultOpen?: boolean;
  /**
   * Permiso del grupo entero. Hace el papel que antes hacía el permiso del
   * módulo: si no lo tienes, no ves NINGÚN ítem de la sección aunque el ítem
   * suelto no pida nada (p. ej. las pantallas de Compras).
   */
  perm?: string | string[];
};

/*
  NAVEGACIÓN POR DOMINIO, EN UN SOLO NIVEL.

  Antes eran dos grupos —OPERACIÓN y GESTIÓN— con módulos que a su vez se
  desplegaban en sub-secciones: unos 46 destinos colgando de dos cabeceras, y
  para llegar a cualquiera había que abrir dos acordeones.

  Ahora cada dominio es su propia sección y los destinos son filas planas con su
  icono. Solo MOSTRADOR arranca abierta: quien entra al sistema casi siempre va
  a vender, y el resto del menú no tiene por qué estorbar hasta que se busque.
*/

const general: NavItem[] = [{ icon: "layout-dashboard", label: "Panel", href: "/" }];

const mostrador: NavItem[] = [
  { icon: "shopping-cart", label: "Punto de venta", href: "/pos" },
  { icon: "receipt", label: "Facturas", href: "/ventas/facturas" },
  { icon: "file-text", label: "Cotizaciones", href: "/ventas/cotizaciones" },
  { icon: "clipboard-list", label: "Pedidos", href: "/ventas/pedidos" },
  { icon: "repeat", label: "Devoluciones", href: "/ventas/devoluciones" },
  { icon: "percent", label: "Promociones", href: "/ventas/promociones", perm: "promociones.gestionar" },
];

const caja: NavItem[] = [
  { icon: "wallet", label: "Apertura y cierre", href: "/cajas" },
  { icon: "dollar-sign", label: "Sangrías", href: "/cajas/sangrias" },
  { icon: "calculator", label: "Control de arqueos", href: "/cajas/arqueo" },
  {
    icon: "landmark",
    label: "Conciliación bancaria",
    href: "/finanzas/conciliacion",
    perm: "finanzas.conciliar",
  },
];

const inventario: NavItem[] = [
  { icon: "boxes", label: "Resumen", href: "/inventario" },
  { icon: "package", label: "Productos", href: "/inventario/productos" },
  { icon: "warehouse", label: "Existencias y kardex", href: "/inventario/existencias" },
  { icon: "building-2", label: "Bodegas", href: "/inventario/bodegas" },
  { icon: "arrow-left-right", label: "Traslados", href: "/inventario/traslados", perm: "inventario.escribir" },
  { icon: "clipboard-check", label: "Toma física", href: "/inventario/toma-fisica", perm: "inventario.escribir" },
  { icon: "package-x", label: "Mermas", href: "/inventario/mermas", perm: "inventario.escribir" },
  { icon: "layers", label: "Lotes y series", href: "/inventario/lotes" },
  { icon: "sliders", label: "Ajustes", href: "/inventario/ajustes", perm: "inventario.escribir" },
  { icon: "bell", label: "Reorden y alertas", href: "/inventario/alertas" },
];

const compras: NavItem[] = [
  { icon: "clipboard-list", label: "Órdenes de compra", href: "/compras/ordenes" },
  { icon: "package-check", label: "Recepciones", href: "/compras/recepciones" },
  { icon: "hand-coins", label: "Cuentas por pagar", href: "/compras/cxp" },
  { icon: "undo-2", label: "Devol. a proveedor", href: "/compras/devoluciones" },
  { icon: "truck", label: "Proveedores", href: "/compras/proveedores" },
  { icon: "file-text", label: "Documento soporte", href: "/compras/documento-soporte", muestra: true },
];

const clientes: NavItem[] = [
  { icon: "contact", label: "Terceros", href: "/clientes" },
  {
    icon: "list-tree",
    label: "Listas de precios",
    href: "/clientes/precios",
    perm: ["cartera.gestionar", "config.administrar"],
  },
  { icon: "hand-coins", label: "Cartera (aging)", href: "/clientes/cartera", perm: "cartera.gestionar" },
  { icon: "banknote", label: "Recibos de caja", href: "/clientes/recibos", perm: "cartera.gestionar" },
];

const taller: NavItem[] = [
  { icon: "wrench", label: "Órdenes de trabajo", href: "/servicios" },
  { icon: "shield-check", label: "Garantías / RMA", href: "/servicios/rma" },
];

const facturacion: NavItem[] = [
  { icon: "file-spreadsheet", label: "Documentos electrónicos", href: "/facturacion" },
  { icon: "scroll-text", label: "Resoluciones", href: "/facturacion/resoluciones", perm: "config.administrar" },
  { icon: "shield-alert", label: "Modo contingencia", href: "/facturacion/contingencia", perm: "config.administrar" },
];

const analisis: NavItem[] = [
  { icon: "bar-chart-3", label: "Ventas", href: "/reportes" },
  { icon: "trending-up", label: "Margen y rentabilidad", href: "/reportes/margen" },
  { icon: "award", label: "Top productos", href: "/reportes/top" },
  { icon: "hand-coins", label: "Cartera", href: "/reportes/cartera" },
];

// Fuera del plan (el usuario la descartó al fijar el alcance a una sede), pero
// se conserva marcada como muestra para que la ruta siga resolviendo su
// migaja si alguien escribe la URL a mano.
const logistica: NavItem[] = [
  { icon: "map-pin", label: "Despachos", href: "/logistica", muestra: true },
  { icon: "route", label: "Hojas de ruta", href: "/logistica/rutas", muestra: true },
  { icon: "dollar-sign", label: "Liquidación de fletes", href: "/logistica/fletes", muestra: true },
];

const administracion: NavItem[] = [
  { icon: "settings", label: "Datos de la empresa", href: "/configuracion", perm: "config.administrar" },
  { icon: "user-cog", label: "Usuarios y roles", href: "/configuracion/usuarios", perm: "usuarios.administrar" },
  { icon: "wallet", label: "Cajas", href: "/configuracion/cajas", perm: "usuarios.administrar" },
  { icon: "users", label: "Empleados y asistencia", href: "/empleados", perm: "empleados.gestionar" },
  // Sin permiso a propósito: cada usuario administra su propio segundo factor,
  // así que la cajera también tiene que poder llegar aquí.
  { icon: "shield", label: "Seguridad (2FA)", href: "/configuracion/seguridad" },
  { icon: "history", label: "Auditoría", href: "/configuracion/auditoria", perm: "auditoria.leer" },
  { icon: "percent", label: "Retenciones", href: "/configuracion/retenciones", perm: "config.administrar" },
  { icon: "activity", label: "Salud del sistema", href: "/configuracion/salud", perm: "config.administrar" },
  { icon: "message-circle", label: "WhatsApp", href: "/configuracion/whatsapp", perm: "config.administrar" },
  {
    icon: "sparkles",
    label: "Centro IA",
    href: "/ia",
    badge: "NUEVO",
    badgeKind: "ai",
    iconClass: "text-ai",
    muestra: true,
  },
];

const todasLasSecciones: NavSection[] = [
  { title: "", icon: "layout-dashboard", items: general, defaultOpen: true },
  { title: "MOSTRADOR", icon: "shopping-cart", items: mostrador, defaultOpen: true, perm: "pos.vender" },
  { title: "CAJA", icon: "wallet", items: caja, perm: "cajas.operar" },
  { title: "INVENTARIO", icon: "boxes", items: inventario, perm: "inventario.leer" },
  { title: "COMPRAS", icon: "truck", items: compras, perm: "compras.gestionar" },
  {
    title: "CLIENTES Y CARTERA",
    icon: "contact",
    items: clientes,
    perm: ["pos.vender", "cartera.gestionar"],
  },
  { title: "TALLER", icon: "wrench", items: taller, perm: "servicios.gestionar" },
  {
    title: "FACTURACIÓN DIAN",
    icon: "file-spreadsheet",
    items: facturacion,
    perm: ["pos.vender", "config.administrar"],
  },
  { title: "ANÁLISIS", icon: "bar-chart-3", items: analisis, perm: "reportes.leer" },
  { title: "LOGÍSTICA", icon: "map-pin", items: logistica },
  { title: "ADMINISTRACIÓN", icon: "settings", items: administracion },
];

/**
 * Las pantallas marcadas `muestra` todavía no tienen lógica real: rellenan la
 * tabla con cifras inventadas. En producción NO se muestran — un usuario no
 * puede distinguir un dato de ejemplo de uno suyo, y confiar en un arqueo falso
 * cuesta plata. Para enseñar el alcance del sistema en una demo:
 *
 *     NEXT_PUBLIC_MOSTRAR_MUESTRAS=1 npm run build
 */
export const MOSTRAR_MUESTRAS = process.env.NEXT_PUBLIC_MOSTRAR_MUESTRAS === "1";

/** ¿Ese href corresponde a una pantalla que aún es de muestra? */
export function esPantallaDeMuestra(href: string): boolean {
  return todasLasSecciones.some((s) => s.items.some((i) => i.href === href && i.muestra));
}

/**
 * Lo que ve el sidebar. El ruteo sigue trabajando sobre la lista COMPLETA
 * (`todasLasSecciones`), para que una URL escrita a mano siga resolviendo su
 * sección y su migaja en vez de romperse.
 */
export const navSections: NavSection[] = MOSTRAR_MUESTRAS
  ? todasLasSecciones
  : todasLasSecciones
      .map((s) => ({ ...s, items: s.items.filter((i) => !i.muestra) }))
      .filter((s) => s.items.length > 0);

/**
 * Tarjetas de la portada: UNA por sección, no una por destino. Si fuera por
 * destino, el Panel pasaría de 12 tarjetas a más de 40 y dejaría de servir como
 * índice.
 */
export type ModuleCard = { icon: string; label: string; href: string; destinos: number };

export const moduleCards: ModuleCard[] = navSections
  .filter((s) => s.title !== "")
  .map((s) => ({
    icon: s.icon,
    label: titleCase(s.title),
    href: s.items[0]?.href ?? "/",
    destinos: s.items.length,
  }));

/** Entrada navegable: cada href real, ligado a la sección que lo contiene. */
type FlatEntry = { item: NavItem; section: NavSection };

const flatEntries: FlatEntry[] = (() => {
  const out: FlatEntry[] = [];
  const seen = new Set<string>();
  for (const section of todasLasSecciones) {
    for (const item of section.items) {
      if (seen.has(item.href)) continue;
      seen.add(item.href);
      out.push({ item, section });
    }
  }
  return out;
})();

/**
 * Longitud de coincidencia de un href contra la ruta actual (-1 = no coincide).
 * La raíz "/" solo coincide exacta; el resto coincide exacta o como prefijo.
 */
function hrefMatchLen(href: string, pathname: string): number {
  if (href === "/") return pathname === "/" ? 1 : -1;
  if (pathname === href) return href.length;
  if (pathname.startsWith(`${href}/`)) return href.length;
  return -1;
}

/** Href navegable MÁS específico que corresponde a la ruta. */
export function activeNavHref(pathname: string): string {
  let best = "";
  let bestLen = -1;
  for (const e of flatEntries) {
    const len = hrefMatchLen(e.item.href, pathname);
    if (len > bestLen) {
      bestLen = len;
      best = e.item.href;
    }
  }
  return best;
}

function activeEntry(pathname: string): FlatEntry | undefined {
  const href = activeNavHref(pathname);
  return flatEntries.find((e) => e.item.href === href);
}

/** Destino de navegación al que pertenece la ruta actual (da el icono del encabezado). */
export function activeModule(pathname: string): NavItem | undefined {
  return activeEntry(pathname)?.item;
}

/** ¿La ruta actual es este ítem? (para resaltar el sidebar). */
export function isModuleActive(item: NavItem, pathname: string): boolean {
  return activeModule(pathname) === item;
}

/** ¿La sección contiene la ruta actual? La usa el sidebar para auto-abrirla. */
export function seccionTieneRuta(section: NavSection, pathname: string): boolean {
  const href = activeNavHref(pathname);
  return section.items.some((i) => i.href === href);
}

/**
 * Href del primer ítem que el usuario puede ver. Landing tras login.
 */
export function firstAccessibleHref(
  check: (perm?: string | string[]) => boolean,
): string | null {
  for (const s of navSections) {
    if (!check(s.perm)) continue;
    for (const item of s.items) {
      if (check(item.perm)) return item.href;
    }
  }
  return null;
}

/** Ítem aplanado para la paleta de comandos / búsqueda global. */
export type CommandItem = { icon: string; label: string; href: string; section: string };

export const commandItems: CommandItem[] = flatEntries
  .filter((e) => MOSTRAR_MUESTRAS || !esPantallaDeMuestra(e.item.href))
  .map((e) => ({
    icon: e.item.icon,
    label: e.item.label,
    href: e.item.href,
    section: titleCase(e.section.title || "General"),
  }));

/** Devuelve [sección, etiqueta] del destino que corresponde a la ruta actual. */
export function findCrumb(pathname: string): { section: string; label: string } {
  const e = activeEntry(pathname);
  if (e) return { section: titleCase(e.section.title || "General"), label: e.item.label };
  const first = flatEntries[0];
  return { section: "General", label: first?.item.label ?? "" };
}

function titleCase(upper: string): string {
  return upper.charAt(0) + upper.slice(1).toLowerCase();
}

/**
 * Recorta la navegación a lo que el usuario puede abrir de verdad.
 *
 * Se filtra en dos niveles —sección e ítem— porque un menú que ofrece pantallas
 * que responden 403 no es un menú, es una trampa. Si a una sección no le queda
 * ningún ítem visible, la sección desaparece.
 */
export function visibleSections(
  sections: NavSection[],
  check: (perm?: string | string[]) => boolean,
): NavSection[] {
  return sections
    .filter((s) => check(s.perm))
    .map((s) => ({ ...s, items: s.items.filter((i) => check(i.perm)) }))
    .filter((s) => s.items.length > 0);
}
