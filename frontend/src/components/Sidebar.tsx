"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./Icon";
import { navSections, isModuleActive, seccionTieneRuta, visibleSections, type NavItem, type NavSection } from "@/lib/nav";
import { useAuth } from "@/context/AuthProvider";
import { useSidebar } from "@/context/SidebarProvider";
import { can, initials } from "@/lib/auth";

function rowClass(active: boolean, collapsed: boolean) {
  return `group relative flex w-full items-center rounded-md text-left text-[14px] transition-colors ${
    collapsed ? "justify-center px-0 py-2" : "gap-2.5 px-2.5 py-2"
  } ${
    active
      ? "bg-sidebar-active font-semibold text-text-primary"
      : "font-medium text-text-sidebar hover:bg-sidebar-hover"
  }`;
}

function RowContent({
  item,
  active,
  collapsed,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
}) {
  return (
    <>
      {active && !collapsed && (
        <span className="absolute -left-3 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-brand" />
      )}
      <Icon
        name={item.icon}
        size={16}
        className={active ? "text-brand" : item.iconClass ?? "text-text-sidebar"}
      />
      {!collapsed && <span className="flex-1">{item.label}</span>}
      {!collapsed &&
        item.badge &&
        (item.badgeKind === "ai" ? (
          <span className="ai-gradient rounded-full px-1.5 py-px text-[10px] font-bold text-white">
            {item.badge}
          </span>
        ) : (
          <span className="rounded-full bg-sidebar-hover px-1.5 py-px text-[11px] font-semibold text-text-secondary">
            {item.badge}
          </span>
        ))}
    </>
  );
}

function NavRow({
  item,
  active,
  collapsed,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
}) {
  const title = collapsed ? item.label : undefined;
  if (item.href) {
    return (
      <Link href={item.href} title={title} className={rowClass(active, collapsed)}>
        <RowContent item={item} active={active} collapsed={collapsed} />
      </Link>
    );
  }
  return (
    <button title={title} className={rowClass(active, collapsed)}>
      <RowContent item={item} active={active} collapsed={collapsed} />
    </button>
  );
}

/** Clave en localStorage de las secciones que el usuario dejó abiertas. */
const ABIERTAS_KEY = "ferreteria:sidebar:abiertas";

function leerAbiertas(): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(window.localStorage.getItem(ABIERTAS_KEY) ?? "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}

/**
 * Grupo del sidebar: una cabecera y sus destinos, todos en un solo nivel.
 *
 * Lo que el usuario abre o cierra SE RECUERDA entre recargas. Sin esto, quien
 * trabaja todo el día en Inventario tenía que volver a abrir la sección en cada
 * arranque; el estado por defecto (`defaultOpen`) solo manda la primera vez.
 *
 * La sección con la ruta activa se abre sola, porque si no el ítem resaltado
 * quedaría escondido dentro de un grupo cerrado.
 */
function NavSectionGroup({
  section,
  pathname,
  collapsed,
}: {
  section: NavSection;
  pathname: string;
  collapsed: boolean;
}) {
  const contieneRuta = seccionTieneRuta(section, pathname);
  const [open, setOpen] = useState(section.defaultOpen ?? false);

  // Se lee en un efecto y no en el estado inicial a propósito: el HTML del
  // servidor no conoce el localStorage, y sembrarlo en `useState` haría que el
  // primer render del cliente no coincidiera con el del servidor (hydration).
  useEffect(() => {
    const guardado = leerAbiertas()[section.title];
    if (guardado !== undefined) setOpen(guardado);
  }, [section.title]);

  useEffect(() => {
    if (contieneRuta) setOpen(true);
  }, [contieneRuta]);

  function alternar() {
    setOpen((v) => {
      const siguiente = !v;
      try {
        window.localStorage.setItem(
          ABIERTAS_KEY,
          JSON.stringify({ ...leerAbiertas(), [section.title]: siguiente }),
        );
      } catch {
        // Modo incógnito o almacenamiento lleno: el menú sigue funcionando,
        // solo deja de recordarse.
      }
      return siguiente;
    });
  }

  // En modo riel solo caben los iconos: no hay cabecera que desplegar.
  if (collapsed) {
    return (
      <div className="flex flex-col gap-0.5 border-t border-border-subtle pt-2 first:border-t-0 first:pt-0">
        {section.items.map((item) => (
          <NavRow key={item.href} item={item} active={isModuleActive(item, pathname)} collapsed />
        ))}
      </div>
    );
  }

  // La sección sin título (el Panel) no lleva cabecera ni sangría.
  if (!section.title) {
    return (
      <div className="flex flex-col gap-0.5">
        {section.items.map((item) => (
          <NavRow
            key={item.href}
            item={item}
            active={isModuleActive(item, pathname)}
            collapsed={false}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      <button
        onClick={alternar}
        aria-expanded={open}
        className="flex items-center gap-1 px-2.5 pb-1.5 pt-1 text-[11px] font-semibold tracking-wider text-text-sidebar-muted transition-colors hover:text-text-sidebar"
      >
        <Icon
          name="chevron-down"
          size={12}
          className={`transition-transform ${open ? "" : "-rotate-90"}`}
        />
        <span className="flex-1 text-left">{section.title}</span>
        {/* Con el grupo cerrado, el punto avisa que lo que estás viendo vive ahí. */}
        {!open && contieneRuta && <span className="h-1.5 w-1.5 rounded-full bg-brand" />}
      </button>

      {open && (
        <div className="ml-4 mt-0.5 flex flex-col gap-0.5 border-l border-border-subtle pl-3">
          {section.items.map((item) => (
            <NavRow
              key={item.href}
              item={item}
              active={isModuleActive(item, pathname)}
              collapsed={false}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const { user, loading, logout } = useAuth();
  const { collapsed, isMobile, mobileOpen, closeMobile } = useSidebar();

  const railMode = collapsed && !isMobile;

  useEffect(() => {
    if (mobileOpen) closeMobile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const check = (perm?: string | string[]) => can(user, perm);
  const sections = visibleSections(navSections, check);
  const roleLabel = user?.roles?.[0] ?? "Sin rol asignado";

  return (
    <>
      <div
        onClick={closeMobile}
        aria-hidden
        className={`fixed inset-0 z-40 bg-black/40 transition-opacity duration-300 lg:hidden ${
          mobileOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
      />

      <aside
        className={`fixed inset-y-0 left-0 z-50 glass-panel flex h-screen flex-col overflow-hidden border-r border-border-subtle bg-surface-solid backdrop-blur-2xl backdrop-saturate-150 lg:h-full lg:rounded-2xl lg:border lg:bg-sidebar transition-transform duration-300 ease-in-out lg:static lg:z-auto lg:translate-x-0 lg:shrink-0 lg:transition-[width] ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        } ${railMode ? "w-[68px]" : "w-[260px]"}`}
      >
        {/* cabecera — alineada con el navbar (h-16 + border-b) */}
        <div
          className={`flex h-16 shrink-0 items-center border-b border-border-subtle ${
            railMode ? "justify-center px-2" : "gap-2.5 px-4"
          }`}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand text-white shadow-sm">
            <Icon name="wrench" size={18} />
          </span>
          {!railMode && (
            <div className="flex flex-col leading-tight">
              <span className="text-[15px] font-bold tracking-tight text-text-primary">Ferretería</span>
              <span className="text-[11px] font-medium text-text-sidebar-muted">
                ERP · Multi-bodega
              </span>
            </div>
          )}
          <button
            onClick={closeMobile}
            aria-label="Cerrar menú"
            className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-text-sidebar-muted transition-colors hover:bg-sidebar-hover lg:hidden"
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <nav
          className={`no-scrollbar flex flex-1 flex-col gap-1 overflow-y-auto py-4 ${
            railMode ? "px-2" : "px-3"
          }`}
        >
          {loading && !user ? (
            <div className="flex flex-col gap-2 px-2.5 pt-2">
              {Array.from({ length: 7 }).map((_, i) => (
                <div
                  key={i}
                  className="h-7 animate-pulse rounded-md bg-sidebar-hover"
                  style={{ opacity: 1 - i * 0.1 }}
                />
              ))}
            </div>
          ) : (
            sections.map((section) => (
              <NavSectionGroup
                key={section.title}
                section={section}
                pathname={pathname}
                collapsed={railMode}
              />
            ))
          )}
        </nav>

        {/* user */}
        <div className={railMode ? "px-2 pb-4" : "px-3 pb-4"}>
          <div
            className={`flex items-center gap-2 border-t border-sidebar-hover pt-3 ${
              railMode ? "justify-center" : ""
            }`}
          >
            {railMode ? (
              <span
                title={user?.name ?? "Invitado"}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-white"
              >
                {user ? initials(user.name) : "··"}
              </span>
            ) : (
              <>
                <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-white">
                    {user ? initials(user.name) : "··"}
                  </span>
                  <div className="flex min-w-0 flex-col text-left leading-tight">
                    <span className="truncate text-[14px] font-semibold text-text-primary">
                      {user?.name ?? "Invitado"}
                    </span>
                    <span className="truncate text-[12px] text-text-sidebar-muted">{roleLabel}</span>
                  </div>
                </div>
                <button
                  onClick={() => void logout()}
                  title="Cerrar sesión"
                  aria-label="Cerrar sesión"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-text-sidebar-muted transition-colors hover:bg-sidebar-hover hover:text-error-text"
                >
                  <Icon name="log-out" size={16} />
                </button>
              </>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}
