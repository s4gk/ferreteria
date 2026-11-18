"use client";

import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

type RenderChildren = (api: { close: () => void }) => ReactNode;

/**
 * Popover genérico: un disparador + contenido flotante que se cierra al
 * hacer click afuera o presionar Esc. El contenido puede ser un nodo o una
 * función que recibe `close` para cerrar desde dentro (ej. al elegir una opción).
 */
export function Dropdown({
  trigger,
  children,
  align = "right",
  width = 264,
}: {
  trigger: ReactNode;
  children: ReactNode | RenderChildren;
  align?: "left" | "right";
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center"
      >
        {trigger}
      </button>

      {open && (
        <div
          className="absolute top-full z-50 mt-2 overflow-hidden rounded-xl border border-border-subtle bg-surface p-1.5 shadow-xl shadow-black/5"
          style={{ width, maxWidth: "calc(100vw - 24px)", [align]: 0 }}
        >
          {typeof children === "function"
            ? (children as RenderChildren)({ close: () => setOpen(false) })
            : children}
        </div>
      )}
    </div>
  );
}

/** Fila de menú estándar usada dentro de un Dropdown. */
export function MenuItem({
  children,
  onClick,
  danger = false,
}: {
  children: ReactNode;
  onClick?: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[14px] font-medium transition-colors ${
        danger
          ? "text-error-text hover:bg-error-soft"
          : "text-text-secondary hover:bg-surface-2"
      }`}
    >
      {children}
    </button>
  );
}
