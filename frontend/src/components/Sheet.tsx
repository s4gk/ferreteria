"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/Icon";

/**
 * Panel lateral (hoja) que entra desde la derecha, al estilo de los
 * inspectores de macOS. Reemplaza los formularios "Nuevo …" que antes se
 * abrían dentro de la página y empujaban la lista hacia abajo: así la lista
 * sigue visible detrás y al cerrar no se pierde el lugar.
 *
 * Se monta en un portal sobre <body> para que ninguna tarjeta (overflow,
 * transform) lo recorte. Se cierra con Esc, con la X o tocando el fondo.
 */
export function SheetCard({
  title,
  icon,
  onClose,
  children,
  width = 720,
}: {
  title: string;
  icon?: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}) {
  const [montado, setMontado] = useState(false);
  useEffect(() => setMontado(true), []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!montado) return null;

  return createPortal(
    <div className="fixed inset-0 z-[80] flex justify-end">
      {/* El desenfoque va en esta capa (hermana del panel) y no en el panel: así
          el panel deja ver la página borrosa sin atrapar modales hijos. */}
      <div className="sheet-fade absolute inset-0 bg-black/20 backdrop-blur-md backdrop-saturate-150" onClick={onClose} aria-hidden />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="sheet-in relative m-0 flex h-full w-full flex-col overflow-hidden border-l border-border-subtle bg-surface-solid sm:m-3 sm:h-[calc(100%-1.5rem)] sm:rounded-2xl sm:border"
        style={{ maxWidth: width }}
      >
        <header className="flex shrink-0 items-center gap-2.5 border-b border-border-subtle px-5 py-4">
          {icon && (
            <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-brand-soft text-brand">
              <Icon name={icon} size={16} />
            </span>
          )}
          <h2 className="flex-1 text-[17px] font-semibold tracking-tight text-text-primary">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-2 text-text-secondary transition-colors hover:bg-border-default hover:text-text-primary"
          >
            <Icon name="x" size={15} />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto p-3 sm:p-4">{children}</div>
      </section>
    </div>,
    document.body,
  );
}
