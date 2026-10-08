"use client";

import { useState } from "react";
import {
  type ColumnDef,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { Icon } from "@/components/Icon";

/**
 * Tabla ordenable.
 *
 * TanStack Table es «headless»: aporta el modelo (orden, filas, celdas) y NO
 * pinta nada, así que el marcado sigue siendo el de la app y no entra una hoja
 * de estilos ajena. Lo que se gana es no volver a escribir el orden a mano en
 * cada pantalla —que es como está hoy el resto del sistema— y que la cabecera
 * sea un `<button>` de verdad, con `aria-sort`, en vez de un `<th>` con onClick.
 *
 * `columns` se define con `ColumnDef` fuera del componente que la usa: si se
 * declara dentro, cambia de identidad en cada render y la tabla se reconstruye
 * entera con cada tecla.
 */
export function DataTable<T>({
  columns,
  data,
  ordenInicial,
  vacio = "No hay nada que mostrar.",
  onRowClick,
}: {
  columns: ColumnDef<T, unknown>[];
  data: T[];
  ordenInicial?: SortingState;
  vacio?: string;
  onRowClick?: (fila: T) => void;
}) {
  const [sorting, setSorting] = useState<SortingState>(ordenInicial ?? []);

  const tabla = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  if (!data.length) {
    return <p className="py-8 text-center text-[12px] text-text-tertiary">{vacio}</p>;
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border-subtle">
      <table className="w-full text-[13px]">
        <thead className="bg-canvas text-[11px] uppercase tracking-wide text-text-tertiary">
          {tabla.getHeaderGroups().map((grupo) => (
            <tr key={grupo.id}>
              {grupo.headers.map((h) => {
                const orden = h.column.getIsSorted();
                const alineaDerecha = (h.column.columnDef.meta as { derecha?: boolean } | undefined)?.derecha;
                return (
                  <th
                    key={h.id}
                    scope="col"
                    aria-sort={orden === "asc" ? "ascending" : orden === "desc" ? "descending" : "none"}
                    className={`px-3 py-2 font-semibold ${alineaDerecha ? "text-right" : "text-left"}`}
                  >
                    {h.isPlaceholder ? null : h.column.getCanSort() ? (
                      <button
                        onClick={h.column.getToggleSortingHandler()}
                        className={`inline-flex items-center gap-1 transition-colors hover:text-text-secondary ${
                          alineaDerecha ? "flex-row-reverse" : ""
                        }`}
                      >
                        {flexRender(h.column.columnDef.header, h.getContext())}
                        <Icon
                          name={orden === "asc" ? "chevron-up" : orden === "desc" ? "chevron-down" : "chevrons-up-down"}
                          size={12}
                          className={orden ? "text-brand" : "opacity-40"}
                        />
                      </button>
                    ) : (
                      flexRender(h.column.columnDef.header, h.getContext())
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {tabla.getRowModel().rows.map((fila) => (
            <tr
              key={fila.id}
              onClick={onRowClick ? () => onRowClick(fila.original) : undefined}
              className={`border-t border-border-subtle ${onRowClick ? "cursor-pointer hover:bg-surface-2" : ""}`}
            >
              {fila.getVisibleCells().map((celda) => {
                const alineaDerecha = (celda.column.columnDef.meta as { derecha?: boolean } | undefined)?.derecha;
                return (
                  <td key={celda.id} className={`px-3 py-2 ${alineaDerecha ? "text-right" : ""}`}>
                    {flexRender(celda.column.columnDef.cell, celda.getContext())}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
