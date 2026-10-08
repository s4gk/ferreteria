"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Icon } from "@/components/Icon";
import { useAuth } from "@/context/AuthProvider";
import { can } from "@/lib/auth";
import { StatTile } from "@/components/charts/StatTile";
import { Tablero } from "@/components/negocio/Tablero";


import { DataTable } from "@/components/ui/DataTable";
import type { ColumnDef } from "@tanstack/react-table";
import { moduleCards } from "@/lib/nav";
import { ModuleRouter, ProductSearchPanel, EstadoCajaPanel, AccionCaja, TurnoCajaProvider } from "@/components/modules/views";

const COP = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const NUM = new Intl.NumberFormat("es-CO");

type Factura = {
  id: string; total: string | number; estado: string; creadoEn: string;
  tercero: { nombre: string } | null;
  pagos: { metodo: string }[];
  documentoFiscal: { estado: string; cufe: string | null } | null;
};

/* `StatCard` se reemplazó por `StatTile`: cifra + variación contra el período
   anterior + minigráfica de tendencia (`components/charts/StatTile.tsx`). */

function isToday(iso: string): boolean {
  const d = new Date(iso), n = new Date();
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
}

/** Variación % contra el período anterior; null si no hay base con qué comparar. */
/** Método de pago en bonito: el backend los manda en MAYÚSCULA_CON_GUION. */
/*
  Columnas FUERA del componente a propósito: si se declaran dentro, cambian de
  identidad en cada render y TanStack reconstruye la tabla entera cada vez.
*/
const COLUMNAS_VENTAS: ColumnDef<Factura, unknown>[] = [
  {
    id: "fecha",
    header: "Fecha",
    accessorFn: (f) => new Date(f.creadoEn).getTime(),
    cell: (c) => (
      <span className="text-text-secondary">
        {new Date(c.row.original.creadoEn).toLocaleDateString("es-CO", { day: "2-digit", month: "short" })}
      </span>
    ),
  },
  {
    id: "cliente",
    header: "Cliente",
    accessorFn: (f) => f.tercero?.nombre ?? "Consumidor final",
    cell: (c) => <span className="text-text-primary">{String(c.getValue())}</span>,
  },
  {
    id: "total",
    header: "Total",
    accessorFn: (f) => Number(f.total),
    meta: { derecha: true },
    cell: (c) => <span className="font-semibold text-text-primary">{COP.format(Number(c.getValue()))}</span>,
  },
  {
    id: "estado",
    header: "Estado",
    accessorFn: (f) => f.estado,
    cell: (c) => (
      <span className="rounded-full bg-canvas px-2 py-0.5 text-[11px] font-semibold text-text-secondary">
        {String(c.getValue())}
      </span>
    ),
  },
  {
    id: "dian",
    header: "DIAN",
    accessorFn: (f) => f.documentoFiscal?.estado ?? "—",
    cell: (c) => <span className="text-[11px] text-text-tertiary">{String(c.getValue())}</span>,
  },
];

function Dashboard() {
  const { user, authFetch } = useAuth();
  const router = useRouter();
  const first = (user?.name ?? "").split(" ")[0] || "de nuevo";
  const [facturas, setFacturas] = useState<Factura[] | null>(null);

  /*
    Solo se comprueba el permiso: las peticiones de reportes las hace el propio
    <Tablero>, que es quien las pinta. Duplicarlas aquí traería los mismos datos
    dos veces.
  */
  const veReportes = can(user, "reportes.leer");

  const hoy = (facturas ?? []).filter((f) => isToday(f.creadoEn));
  const ventasHoy = hoy.reduce((a, f) => a + Number(f.total), 0);
  const ticketProm = hoy.length ? ventasHoy / hoy.length : 0;
  const aceptadas = (facturas ?? []).filter((f) => f.documentoFiscal?.estado === "ACEPTADO").length;
  const recientes = [...(facturas ?? [])].sort((a, b) => +new Date(b.creadoEn) - +new Date(a.creadoEn)).slice(0, 8);

  return (
    // Un solo estado de caja para el botón del encabezado y la franja de abajo.
    <TurnoCajaProvider>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-bold tracking-tight text-text-primary">Hola, {first} 👋</h1>
          <p className="mt-1 text-[13px] text-text-secondary">Gestión de ventas de la ferretería · punto de venta, facturación DIAN y cartera.</p>
        </div>
        {/* La acción del encabezado es la de la CAJA: abrirla si está cerrada,
            ir a vender si ya está abierta. El «Nueva venta» fijo de antes
            llevaba al POS aunque sin turno no se pudiera vender nada. */}
        <AccionCaja />
      </header>

      {/* Abrir la caja se hace AQUÍ. Antes era una pantalla completa que se
          cruzaba delante del POS; ahora es una franja en el tablero, que es la
          primera pantalla que ve el cajero al entrar. */}
      <EstadoCajaPanel />

      {/*
        El tablero ejecutivo va detrás del permiso de reportes: la cajera recibe
        403 en esos endpoints, y sin la comprobación le quedarían recuadros
        rotos. A ella se le enseñan las cifras de su día, que es lo suyo.
      */}
      {veReportes ? (
        <Tablero nombre={`del ${new Date().toLocaleDateString("es-CO", { day: "numeric", month: "long" })}`} />
      ) : (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile icon="dollar-sign" label="Ventas de hoy" tono="brand" value={COP.format(ventasHoy)} />
          <StatTile icon="receipt" label="Tickets de hoy" tono="neutral" value={NUM.format(hoy.length)} />
          <StatTile icon="trending-up" label="Ticket promedio hoy" tono="success" value={COP.format(ticketProm)} />
          <StatTile icon="file-spreadsheet" label="Aceptadas DIAN" tono="warning" value={NUM.format(aceptadas)} />
        </section>
      )}

      <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1.4fr_1fr]">
        <div className="rounded-xl border border-border-subtle bg-surface p-4 md:p-5">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Icon name="receipt" size={16} className="text-brand" />
              <h3 className="text-[14px] font-bold text-text-primary">Ventas recientes</h3>
            </div>
            <Link href="/ventas/facturas" className="text-[12px] font-semibold text-brand hover:underline">Ver todas</Link>
          </div>
          {!facturas ? (
            <p className="py-8 text-center text-[12px] text-text-tertiary">Cargando…</p>
          ) : (
            <DataTable
              columns={COLUMNAS_VENTAS}
              data={recientes}
              ordenInicial={[{ id: "fecha", desc: true }]}
              vacio="Aún no hay ventas. Registra la primera en el punto de venta."
              onRowClick={(f) => router.push(`/ventas/facturas?id=${f.id}`)}
            />
          )}
        </div>
        <ProductSearchPanel />
      </section>

      <section>
        <h2 className="mb-3 text-[13px] font-bold uppercase tracking-wider text-text-tertiary">Módulos</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {moduleCards.map((m) => (
            <Link key={m.label} href={m.href} className="group flex flex-col rounded-xl border border-border-subtle bg-surface p-4 transition-all hover:border-brand hover:shadow-sm">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-soft text-brand transition-colors group-hover:bg-brand group-hover:text-white">
                <Icon name={m.icon} size={18} />
              </span>
              <span className="mt-3 text-[14px] font-bold text-text-primary">{m.label}</span>
              <span className="mt-0.5 text-[12px] text-text-tertiary">
                {m.destinos === 1 ? "1 pantalla" : `${m.destinos} pantallas`}
              </span>
            </Link>
          ))}
        </div>
      </section>
    </TurnoCajaProvider>
  );
}

export default function AppPage() {
  const pathname = usePathname();
  if (pathname === "/") return <Dashboard />;
  return <ModuleRouter pathname={pathname} />;
}
