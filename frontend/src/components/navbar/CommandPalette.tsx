"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "../Icon";
import { commandItems, type CommandItem } from "@/lib/nav";
import { toast } from "../ui/Toast";

export const OPEN_COMMAND_EVENT = "nexus:command-palette";

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Abrir con ⌘K / Ctrl+K o por evento (click en el buscador del navbar).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    }
    function onOpen() {
      setOpen(true);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_EVENT, onOpen);
    };
  }, []);

  // Reset al abrir.
  useEffect(() => {
    if (open) {
      setQuery("");
      setCursor(0);
      // foco tras montar
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commandItems;
    return commandItems.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        it.section.toLowerCase().includes(q),
    );
  }, [query]);

  // Mantener el cursor dentro de rango.
  useEffect(() => {
    setCursor((c) => Math.min(c, Math.max(0, results.length - 1)));
  }, [results.length]);

  function choose(item: CommandItem | undefined) {
    if (!item) return;
    setOpen(false);
    if (item.href) {
      router.push(item.href);
    } else {
      toast(`${item.label} — módulo en construcción`, "sparkles");
    }
  }

  function onInputKey(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(results[cursor]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center bg-black/40 px-3 pt-[12vh] backdrop-blur-sm"
      onMouseDown={() => setOpen(false)}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* input */}
        <div className="flex items-center gap-2.5 border-b border-border-subtle px-4">
          <Icon name="search" size={16} className="text-text-tertiary" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKey}
            placeholder="Buscar módulos y páginas…"
            className="h-12 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary"
          />
          <kbd className="rounded border border-border-subtle bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold text-text-tertiary">
            ESC
          </kbd>
        </div>

        {/* results */}
        <div className="max-h-[46vh] overflow-y-auto p-2">
          {results.length === 0 ? (
            <p className="px-3 py-8 text-center text-[14px] text-text-tertiary">
              Sin resultados para “{query}”.
            </p>
          ) : (
            results.map((it, i) => (
              <button
                key={`${it.section}-${it.label}`}
                onMouseEnter={() => setCursor(i)}
                onClick={() => choose(it)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
                  i === cursor ? "bg-surface-2" : ""
                }`}
              >
                <Icon
                  name={it.icon}
                  size={16}
                  className={it.href ? "text-text-secondary" : "text-text-tertiary"}
                />
                <span className="flex-1 text-[14px] font-medium text-text-primary">
                  {it.label}
                </span>
                <span className="text-[12px] font-medium uppercase tracking-wide text-text-tertiary">
                  {it.section.toLowerCase()}
                </span>
                {i === cursor && (
                  <Icon
                    name="corner-down-left"
                    size={13}
                    className="text-text-tertiary"
                  />
                )}
              </button>
            ))
          )}
        </div>

        {/* footer — atajos de teclado, ocultos en móvil */}
        <div className="hidden items-center gap-4 border-t border-border-subtle px-4 py-2.5 text-[12px] text-text-tertiary sm:flex">
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-border-subtle bg-surface-2 px-1 py-0.5">↑↓</kbd>
            navegar
          </span>
          <span className="flex items-center gap-1">
            <kbd className="rounded border border-border-subtle bg-surface-2 px-1 py-0.5">↵</kbd>
            abrir
          </span>
        </div>
      </div>
    </div>
  );
}
