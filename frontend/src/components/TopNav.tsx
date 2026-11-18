"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Icon } from "./Icon";
import { ThemeToggle } from "./ThemeToggle";
import { Dropdown, MenuItem } from "./ui/Dropdown";
import { toast } from "./ui/Toast";
import { CommandPalette, OPEN_COMMAND_EVENT } from "./navbar/CommandPalette";
import { findCrumb } from "@/lib/nav";
import { useAuth } from "@/context/AuthProvider";
import { useSidebar } from "@/context/SidebarProvider";
import { initials, PERM } from "@/lib/auth";

/*
  La campana pedía `/inventory/alerts` —en inglés— y esa ruta NO existe en este
  sistema: es herencia del proyecto del que se copió el andamiaje. O sea que
  respondía 404 en CADA carga de página (tres peticiones perdidas contando el
  «run» y el «read-all») y la campana no enseñaba nunca nada.

  Ahora usa la alerta de reorden de verdad: los productos activos cuyo saldo
  cayó al mínimo o por debajo. Eso sí le sirve a una ferretería.
*/
type AlertaReorden = {
  id: string;
  sku: string;
  nombre: string;
  udmBase: string | null;
  stockTotal: number;
  stockMinimo: number;
  faltante: number;
};


function fire(event: string) {
  window.dispatchEvent(new CustomEvent(event));
}

export function TopNav() {
  const pathname = usePathname();
  const router = useRouter();
  const crumb = findCrumb(pathname);
  const { collapsed, toggle, isMobile, openMobile } = useSidebar();
  const { user, logout, can, authFetch } = useAuth();
  const avatar = user ? initials(user.name) : "··";
  const roleLabel = user?.roles?.[0] ?? "Sin rol";

  const canSeeAlerts = can(PERM.INV_READ);
  const [alerts, setAlerts] = useState<AlertaReorden[]>([]);
  const [vistas, setVistas] = useState<Set<string>>(new Set());
  const unread = alerts.filter((a) => !vistas.has(a.id)).length;

  const loadAlerts = useCallback(async () => {
    if (!user || !canSeeAlerts) return;
    try {
      const res = await authFetch("/inventario/alertas/reorden");
      if (res.ok) setAlerts(await res.json());
    } catch {
      /* silencioso: la campana es best-effort */
    }
  }, [user, canSeeAlerts, authFetch]);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  /*
    Lo leído se recuerda en el navegador y no en el servidor: una alerta de
    reorden no es un mensaje, es un ESTADO del inventario —se apaga sola cuando
    entra mercancía—, así que no hay nada que marcar en la base. Guardar aquí
    cuáles ya vio este usuario evita el punto rojo permanente sin inventarse una
    tabla de notificaciones.
  */
  function markAllRead() {
    const ids = new Set(alerts.map((a) => a.id));
    setVistas(ids);
    try { window.localStorage.setItem("alertas-vistas", JSON.stringify([...ids])); } catch { /* incógnito */ }
  }

  useEffect(() => {
    try {
      const guardadas = JSON.parse(window.localStorage.getItem("alertas-vistas") ?? "[]") as string[];
      setVistas(new Set(guardadas));
    } catch { /* incógnito */ }
  }, []);

  function openAlert(_a: AlertaReorden) {
    router.push("/inventario/alertas");
  }

  const squareBtn =
    "flex h-10 w-10 items-center justify-center rounded-lg bg-surface-2 text-text-secondary transition-colors hover:bg-border-subtle";

  return (
    <header className="glass-panel flex h-16 shrink-0 items-center gap-2 border-b border-border-subtle bg-surface px-4 sm:gap-4 sm:px-6 lg:rounded-2xl lg:border">

      {/* menú: hamburguesa (abre drawer) en móvil · plegar riel en escritorio */}
      <button
        onClick={isMobile ? openMobile : toggle}
        title={isMobile ? "Abrir menú" : collapsed ? "Mostrar menú" : "Ocultar menú"}
        aria-label={isMobile ? "Abrir menú" : collapsed ? "Mostrar menú" : "Ocultar menú"}
        className={`-ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-text-secondary transition-colors hover:bg-surface-2 sm:-ml-2 ${
          collapsed && !isMobile ? "bg-surface-2" : ""
        }`}
      >
        <Icon
          name={isMobile ? "menu" : collapsed ? "panel-left" : "panel-left-close"}
          size={18}
        />
      </button>

      {/* breadcrumb dinámico — oculto en móvil para ahorrar espacio */}
      <div className="hidden min-w-0 items-center gap-2 sm:flex">
        <span className="truncate text-[14px] font-medium text-text-tertiary">{crumb.section}</span>
        <Icon name="chevron-right" size={14} className="shrink-0 text-text-tertiary" />
        <span className="truncate text-[14px] font-semibold text-text-primary">{crumb.label}</span>
      </div>

      {/* en móvil el título de la sección actual reemplaza al breadcrumb */}
      <span className="truncate text-[14px] font-semibold text-text-primary sm:hidden">
        {crumb.label}
      </span>

      <div className="flex-1" />

      {/* búsqueda global → abre la paleta de comandos (versión completa en ≥lg) */}
      <button
        onClick={() => fire(OPEN_COMMAND_EVENT)}
        className="hidden h-9 w-[260px] items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 text-left transition-colors hover:border-border-default lg:flex xl:w-[340px]"
      >
        <Icon name="search" size={14} className="text-text-tertiary" />
        <span className="flex-1 truncate whitespace-nowrap text-[13px] text-text-tertiary">
          Buscar pantallas…
        </span>
        <kbd className="rounded border border-border-subtle bg-surface px-1.5 py-0.5 text-[11px] font-semibold text-text-tertiary">
          ⌘K
        </kbd>
      </button>

      {/* búsqueda compacta (icono) en móvil/tablet */}
      <button
        onClick={() => fire(OPEN_COMMAND_EVENT)}
        aria-label="Buscar"
        title="Buscar"
        className={`${squareBtn} lg:hidden`}
      >
        <Icon name="search" size={16} />
      </button>

      <ThemeToggle />

      {/* notificaciones */}
      <Dropdown
        width={320}
        trigger={
          <div className={`relative ${squareBtn}`}>
            <Icon name="bell" size={16} />
            {unread > 0 && (
              <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full border-[1.5px] border-surface-2 bg-error" />
            )}
          </div>
        }
      >
        <div className="flex items-center justify-between px-2.5 pb-1.5 pt-1">
          <span className="text-[14px] font-bold text-text-primary">Notificaciones</span>
          {unread > 0 && (
            <button
              onClick={markAllRead}
              className="text-[12px] font-semibold text-brand hover:underline"
            >
              Marcar leídas
            </button>
          )}
        </div>
        {alerts.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 px-3 py-6 text-center">
            <Icon name="check" size={18} className="text-text-tertiary" />
            <span className="text-[13px] text-text-tertiary">
              {canSeeAlerts ? "Sin alertas de inventario" : "Sin notificaciones"}
            </span>
          </div>
        ) : (
          <div className="max-h-[360px] overflow-y-auto">
            {alerts.slice(0, 20).map((a) => {
              const sinNada = a.stockTotal <= 0;
              const isUnread = !vistas.has(a.id);
              return (
                <button
                  key={a.id}
                  onClick={() => openAlert(a)}
                  className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface-2 ${
                    isUnread ? "" : "opacity-60"
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                      sinNada ? "bg-error-soft" : "bg-warning-soft"
                    }`}
                  >
                    <Icon
                      name={sinNada ? "package-x" : "alert-triangle"}
                      size={13}
                      className={sinNada ? "text-error-text" : "text-warning-text"}
                    />
                  </span>
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-[13px] font-semibold text-text-primary">{a.nombre}</span>
                    <span className="text-[12px] text-text-secondary">
                      {sinNada
                        ? "Sin existencias"
                        : `Quedan ${a.stockTotal} ${a.udmBase ?? ""} · mínimo ${a.stockMinimo}`}
                    </span>
                    <span className="text-[12px] text-text-tertiary">
                      Faltan {a.faltante} {a.udmBase ?? ""} para el mínimo
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Dropdown>

      {/* usuario */}
      <Dropdown
        width={240}
        trigger={
          <div className="flex h-9 items-center gap-2 rounded-full bg-surface-2 px-1 pr-2 transition-colors hover:bg-border-subtle">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-[12px] font-semibold text-white">
              {avatar}
            </span>
            <Icon name="chevron-down" size={14} className="text-text-secondary" />
          </div>
        }
      >
        {({ close }) => (
          <>
            <div className="flex items-center gap-2.5 px-2.5 pb-2 pt-1">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-[13px] font-semibold text-white">
                {avatar}
              </span>
              <div className="flex min-w-0 flex-col leading-tight">
                <span className="truncate text-[14px] font-semibold text-text-primary">
                  {user?.name ?? "Invitado"}
                </span>
                <span className="truncate text-[12px] text-text-tertiary">
                  {user?.email ?? roleLabel}
                </span>
              </div>
            </div>
            <div className="px-2.5 pb-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand">
                <Icon name="shield-check" size={11} /> {roleLabel}
              </span>
            </div>
            <div className="my-1 h-px bg-border-subtle" />
            <MenuItem onClick={() => { close(); toast("Perfil — módulo en construcción", "user"); }}>
              <Icon name="user" size={15} className="text-text-tertiary" /> Mi perfil
            </MenuItem>
            <MenuItem onClick={() => { close(); toast("Configuración — módulo en construcción", "settings"); }}>
              <Icon name="settings" size={15} className="text-text-tertiary" /> Configuración
            </MenuItem>
            <div className="my-1 h-px bg-border-subtle" />
            <MenuItem danger onClick={() => { close(); void logout(); }}>
              <Icon name="log-out" size={15} className="text-error-text" /> Cerrar sesión
            </MenuItem>
          </>
        )}
      </Dropdown>

      {/* overlays montados una vez con el navbar */}
      <CommandPalette />
    </header>
  );
}
