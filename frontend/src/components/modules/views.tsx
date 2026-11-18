"use client";

/**
 * Vistas de los módulos. Inventario consume datos REALES del backend NestJS
 * (existencias, bodegas, kardex, ajustes, alertas de reorden). El resto de
 * módulos muestran vistas representativas (datos de muestra) con la estructura
 * que les corresponde, hasta que se implemente su lógica por fases.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/Icon";
import { SheetCard } from "@/components/Sheet";
import { Dropdown } from "@/components/ui/Dropdown";
import { useAuth } from "@/context/AuthProvider";
import { PERM } from "@/lib/auth";
import { activeNavHref, activeModule, findCrumb, MOSTRAR_MUESTRAS } from "@/lib/nav";
import { mensajeDeError } from "@/lib/errores";
import { ImagenProducto, reducirImagen } from "@/components/ImagenProducto";
import { Pagination } from "@/components/ui/Pagination";

/* ───────────────────────── helpers ───────────────────────── */

const COP = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  maximumFractionDigits: 0,
});
const NUM = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
const money = (n: unknown) => COP.format(Number(n) || 0);
const num = (n: unknown) => NUM.format(Number(n) || 0);

/**
 * Descarga un archivo generado en el navegador (plantillas, exportes).
 * El BOM va a propósito: sin él Excel en Windows abre las tildes rotas.
 */
function descargarArchivo(nombre: string, contenido: string, tipo = "text/csv;charset=utf-8") {
  const blob = new Blob([tipo.startsWith("text/csv") ? "﻿" + contenido : contenido], { type: tipo });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Serializa a CSV con separador `;`, que es lo que Excel en configuración
 * regional colombiana espera (con `,` mete todo en una sola columna).
 */
function aCsv(cols: string[], filas: (string | number)[][]): string {
  const celda = (v: string | number) => {
    const s = String(v ?? "");
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(";"), ...filas.map((f) => f.map(celda).join(";"))].join("\n");
}

/**
 * Número en formato colombiano. "1.234,56" → 1234.56 y "18.500" → 18500:
 * cuando solo hay puntos y el último grupo tiene 3 dígitos son separadores de
 * miles, que es como sale de cualquier Excel local.
 */
function numeroCo(v: unknown): number | undefined {
  const s = String(v ?? "").trim().replace(/\s|\$/g, "");
  if (!s) return undefined;
  let limpio = s;
  if (s.includes(",")) limpio = s.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) limpio = s.replace(/\./g, "");
  const n = Number(limpio);
  return Number.isFinite(n) ? n : undefined;
}

// Estilos de formulario compartidos por las vistas que mutan (crear producto/bodega/traslado, ajustes).
const FIELD = "w-full rounded-lg border border-border-default bg-canvas px-3 py-2.5 text-[14px] text-text-primary outline-none focus:border-border-focus";
const LABEL = "mb-1.5 block text-[13px] font-semibold text-text-secondary";

const MODULE_META: Record<string, { title: string; desc: string; phase: string }> = {
  inventario: { title: "Inventario y catálogo", desc: "Multi-UDM, kardex inmutable y multi-bodega. El saldo se deriva de los movimientos; nunca se edita a mano.", phase: "Fase 1" },
  pos: { title: "Punto de venta", desc: "Facturación keyboard-first con búsqueda instantánea, pagos múltiples y modo contingencia DIAN.", phase: "Fase 1" },
  ventas: { title: "Ventas", desc: "Facturas, cotizaciones, devoluciones con nota crédito y pedidos por encargo.", phase: "Fase 1–2" },
  clientes: { title: "Clientes y cartera", desc: "Terceros unificados, listas de precios por perfil, crédito y cartera por antigüedad.", phase: "Fase 2" },
  compras: { title: "Compras y proveedores", desc: "Órdenes de compra, recepciones parciales, costo promedio, CxP y documento soporte DIAN.", phase: "Fase 1–2" },
  cajas: { title: "Cajas y turnos", desc: "Apertura con fondo inicial, arqueo ciego, sangrías justificadas y cierre por turno.", phase: "Fase 2" },
  finanzas: { title: "Finanzas", desc: "Conciliación bancaria: cruce de pagos y transferencias contra el extracto.", phase: "Fase 2" },
  logistica: { title: "Logística y despachos", desc: "Consolidación de carga, hojas de ruta móviles y liquidación de fletes.", phase: "Fase 4" },
  servicios: { title: "Servicios técnicos", desc: "Órdenes de trabajo con materiales y mano de obra, y garantías/RMA por serie.", phase: "Fase 5" },
  facturacion: { title: "Facturación electrónica DIAN", desc: "XML UBL 2.1, CUFE, notas crédito/débito, resoluciones y modo contingencia.", phase: "Fase 1" },
  empleados: { title: "Empleados y asistencia", desc: "Maestro de empleados, asistencia básica y auditoría de novedades.", phase: "Fase 5" },
  reportes: { title: "Reportes y dashboards", desc: "Ventas, rotación, cartera (aging), flujo de caja y márgenes. Export PDF/Excel.", phase: "Fase 2–6" },
  configuracion: { title: "Configuración", desc: "Datos de empresa (NIT, resolución, certificado DIAN), usuarios y roles, integraciones.", phase: "Transversal" },
  ia: { title: "Centro IA", desc: "Asistentes y automatizaciones inteligentes sobre los datos del ERP.", phase: "Fase 6" },
};

function useApi() {
  const { authFetch } = useAuth();
  return useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const res = await authFetch(path, init);
      if (!res.ok) throw new Error(`${res.status}`);
      return (await res.json()) as T;
    },
    [authFetch],
  );
}

/* ───────────────────────── primitivos UI ───────────────────────── */

function PageHead({ pathname, actions }: { pathname: string; actions?: React.ReactNode }) {
  const crumb = findCrumb(pathname);
  const seg = pathname.split("/").filter(Boolean)[0] ?? "";
  const meta = MODULE_META[seg];
  const mod = activeModule(pathname);
  return (
    // La migaja (sección › pantalla) ya la muestra la barra superior; aquí solo
    // el título, grande, como el encabezado de una app de macOS.
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-[14px] bg-brand-soft text-brand">
          <Icon name={mod?.icon ?? "package"} size={22} />
        </span>
        <div className="flex-1">
          <p className="text-[12px] font-medium text-text-tertiary">{crumb.section}</p>
          <h1 className="text-[26px] font-bold leading-tight tracking-tight text-text-primary">
            {crumb.label ?? meta?.title}
          </h1>
          {/* Aquí iba la etiqueta «Fase 1–2» del roadmap. Era una nota de
              desarrollo: al ferretero no le dice nada y en una demo hace pensar
              que la pantalla está a medias. */}
        </div>
        {actions}
      </div>
    </header>
  );
}

function Stat({ icon, label, value, tone = "brand" }: { icon: string; label: string; value: string; tone?: "brand" | "success" | "warning" | "accent" }) {
  const toneBg = { brand: "bg-brand-soft text-brand", success: "bg-success-soft text-success-text", warning: "bg-warning-soft text-warning-text", accent: "bg-sidebar-active text-brand" }[tone];
  return (
    <div className="rounded-xl border border-border-subtle bg-surface p-4">
      <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${toneBg}`}>
        <Icon name={icon} size={17} />
      </span>
      <p className="mt-3 text-[20px] font-bold tracking-tight text-text-primary">{value}</p>
      <p className="text-[13px] text-text-tertiary">{label}</p>
    </div>
  );
}

function Card({ title, icon, children, right }: { title?: string; icon?: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border-subtle bg-surface">
      {title && (
        <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-3">
          {icon && <Icon name={icon} size={16} className="text-brand" />}
          <h3 className="text-[15px] font-semibold tracking-tight text-text-primary">{title}</h3>
          <div className="ml-auto">{right}</div>
        </div>
      )}
      <div className="p-2">{children}</div>
    </section>
  );
}

type Col = { key: string; label: string; align?: "right"; badge?: boolean };

function badgeTone(v: string): string {
  const s = v.toLowerCase();
  if (/(ok|pagad|recibid|entregad|activ|aprobad|legaliz|conciliad|cerrad|disponible)/.test(s)) return "bg-success-soft text-success-text";
  if (/(bajo|mora|vencid|pendiente|tránsito|transito|contingencia|parcial|borrador|abiert)/.test(s)) return "bg-warning-soft text-warning-text";
  if (/(agotad|anulad|rechazad|crítico|critico|bloquead)/.test(s)) return "bg-error-soft text-error-text";
  return "bg-surface-2 text-text-secondary";
}

function Table({ cols, rows, onRow, activeRow }: { cols: Col[]; rows: Record<string, React.ReactNode>[]; onRow?: (r: Record<string, React.ReactNode>, i: number) => void; activeRow?: number }) {
  if (rows.length === 0) return <Empty />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[14px]">
        <thead>
          <tr className="border-b border-border-subtle text-left">
            {cols.map((c) => (
              <th key={c.key} className={`whitespace-nowrap px-3 py-2.5 text-[12px] font-semibold text-text-tertiary ${c.align === "right" ? "text-right" : ""}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={i}
              onClick={onRow ? () => onRow(r, i) : undefined}
              className={`group border-b border-border-subtle last:border-0 ${onRow ? "cursor-pointer" : ""} ${activeRow === i ? "bg-brand-soft/40" : "hover:bg-surface-2"}`}
            >
              {cols.map((c) => (
                <td key={c.key} className={`px-3 py-3 text-text-secondary ${c.align === "right" ? "text-right tabular-nums" : ""}`}>
                  {/* El estado normal ("OK") va discreto: así resaltan solo las excepciones. */}
                  {c.badge && r[c.key] === "OK" ? (
                    <span className="inline-flex items-center gap-1.5 text-[12px] text-text-tertiary">
                      <span className="h-1.5 w-1.5 rounded-full bg-success" /> OK
                    </span>
                  ) : c.badge && typeof r[c.key] === "string" ? (
                    <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${badgeTone(r[c.key] as string)}`}>
                      {r[c.key]}
                    </span>
                  ) : (
                    r[c.key]
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Loading() {
  return (
    // Esqueleto con la forma de una lista en vez de un "Cargando…" suelto.
    <div className="flex flex-col gap-3 px-3 py-4" aria-label="Cargando…" role="status">
      {[0.92, 0.78, 0.86, 0.7, 0.82].map((w, i) => (
        <div key={i} className="flex items-center gap-4">
          <div className="h-3.5 animate-pulse rounded-full bg-surface-2" style={{ width: `${w * 40}%` }} />
          <div className="h-3.5 flex-1 animate-pulse rounded-full bg-surface-2 opacity-60" />
        </div>
      ))}
    </div>
  );
}
/**
 * Botón de acción con espera visible.
 *
 * Deshabilitar un botón NO es avisar: a 200 ms de red el usuario no ve nada y
 * vuelve a pulsar, o cree que no funcionó —que es justo lo que pasaba al borrar
 * una caja—. Aquí, mientras la acción corre, el icono se cambia por un girador y
 * el texto por su versión en gerundio.
 *
 * Si no se le pasa `cargando`, el botón lleva su PROPIO estado: el sitio que lo
 * usa no tiene que acordarse de crear un `busy`, que es como se olvidaba antes.
 */
function BotonAccion({
  onClick, children, icono, textoCargando, cargando, disabled, className = "", title, type = "button",
}: {
  onClick?: () => void | Promise<void>;
  children: React.ReactNode;
  icono?: string;
  /** Texto mientras corre. Sin él se mantiene el normal y solo gira el icono. */
  textoCargando?: string;
  /** Espera compartida con el resto del formulario; si se omite, la lleva él. */
  cargando?: boolean;
  disabled?: boolean;
  className?: string;
  title?: string;
  type?: "button" | "submit";
}) {
  const [propio, setPropio] = useState(false);
  const esperando = cargando ?? propio;

  async function ejecutar() {
    if (!onClick || esperando) return;
    setPropio(true);
    try {
      await onClick();
    } finally {
      // Si el componente se desmontó (la fila desaparece al borrarla), React 18+
      // ignora este set sin avisar por consola.
      setPropio(false);
    }
  }

  return (
    <button
      type={type}
      title={title}
      disabled={disabled || esperando}
      onClick={onClick ? () => void ejecutar() : undefined}
      className={`${className} disabled:opacity-60`}
      aria-busy={esperando || undefined}
    >
      {icono && <Icon name={esperando ? "loader" : icono} size={14} className={esperando ? "animate-spin" : ""} />}
      {esperando && textoCargando ? textoCargando : children}
    </button>
  );
}

type BodegaOpcion = { id: string; nombre: string; codigo?: string };

/**
 * Selector de bodega/sede que DESAPARECE cuando solo hay una.
 *
 * Una ferretería de un solo local no tiene nada que elegir: un desplegable de
 * una sola opción es ruido en cada formulario y un clic de más en el mostrador.
 * Con una bodega el campo no se pinta y el id se fija solo; con dos o más se
 * comporta como el <select> de siempre.
 *
 * El auto-seleccionado vive AQUÍ y no en cada vista a propósito: las diez
 * pantallas que usan esto ya hacían su propio `setBodegaId(b[0]?.id)`, y si el
 * campo se oculta pero una sola se olvida de fijarlo, el POST sale sin bodega y
 * el error aparece recién al guardar.
 */
function CampoBodega({
  bodegas,
  value,
  onChange,
  label = "Bodega",
  etiqueta = (b: BodegaOpcion) => b.nombre,
  className = FIELD,
}: {
  bodegas: BodegaOpcion[];
  value: string;
  onChange: (id: string) => void;
  /** `null` = sin <label>, para las rejillas que ya traen su propia cabecera. */
  label?: string | null;
  etiqueta?: (b: BodegaOpcion) => string;
  className?: string;
}) {
  const unicaId = bodegas.length === 1 ? bodegas[0].id : null;

  // Red de seguridad del párrafo de arriba. `onChange` queda fuera de las
  // dependencias porque las vistas lo pasan como arrow inline (identidad nueva
  // en cada render); con él dentro, el efecto se repetiría sin necesidad.
  useEffect(() => {
    if (unicaId && value !== unicaId) onChange(unicaId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unicaId, value]);

  if (bodegas.length <= 1) return null;

  const select = (
    <select className={className} value={value} onChange={(e) => onChange(e.target.value)}>
      {bodegas.map((b) => <option key={b.id} value={b.id}>{etiqueta(b)}</option>)}
    </select>
  );
  if (label === null) return select;
  return <div><label className={LABEL}>{label}</label>{select}</div>;
}

function ErrorBox({ msg }: { msg?: string }) {
  return (
    <div className="flex items-center gap-2 px-3 py-6 text-[14px] text-error-text">
      <Icon name="alert-circle" size={15} /> No se pudo cargar. {msg}
    </div>
  );
}
function Empty({ text = "Sin registros." }: { text?: string }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-3 py-10 text-center text-text-tertiary">
      <Icon name="package-x" size={20} />
      <span className="text-[13px]">{text}</span>
    </div>
  );
}

/* ───────────────────────── búsqueda de productos (API real) ───────────────────────── */

type Producto = {
  id: string;
  sku: string;
  nombre: string;
  codigoBarras: string | null;
  stockMinimo?: string | number;
  precioVenta?: string | number;
  costoPromedio?: string | number;
  clasificacionIva?: string;
  activo?: boolean;
  pesable?: boolean;
  /** Servicio (mano de obra, instalación): se factura pero no tiene existencias. */
  esServicio?: boolean;
  /** Kit/combo: al venderse descuenta sus componentes, no a sí mismo (RF-INV-04). */
  esKit?: boolean;
  /** Nombre del archivo de la foto; null o ausente = sin foto. */
  imagenArchivo?: string | null;
  manejaLote?: boolean;
  manejaSerie?: boolean;
  stockTotal?: number;
  /** Saldo en la bodega consultada (UDM base). Lo llena `?bodegaId=` en la búsqueda. */
  stock?: string | number;
  valor?: number;
  categoria?: { id?: string; nombre: string } | null;
  categoriaId?: string | null;
  udms?: Array<{ esBase: boolean; factor: string | number; udm: { id: string; codigo: string; nombre: string } }>;
};
type Udm = { id: string; codigo: string; nombre: string };
type Categoria = { id: string; nombre: string; padreId?: string | null };

export function ProductSearchPanel() {
  const api = useApi();
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Producto[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "error" | "ok">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const run = useCallback(
    async (term: string) => {
      setState("loading");
      try {
        const data = await api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(term)}&limit=12`);
        setItems(data);
        setState("ok");
      } catch {
        setItems([]);
        setState("error");
      }
    },
    [api],
  );

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    // Con el campo vacío no se pregunta nada: el backend devuelve [] igual, así
    // que era una petición por cada carga del Panel para no enseñar nada.
    if (!q.trim()) { setItems([]); setState("idle"); return; }
    timer.current = setTimeout(() => void run(q), 250);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [q, run]);

  return (
    <Card title="Búsqueda de productos" icon="search">
      <div className="relative px-1 pb-1">
        <Icon name="boxes" size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-tertiary" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
          placeholder="Busca por nombre, SKU o código de barras…"
          className="w-full rounded-lg border border-border-default bg-canvas px-3 py-2.5 pl-9 text-[14px] text-text-primary outline-none transition-colors placeholder:text-text-tertiary focus:border-border-focus"
        />
      </div>
      <div className="px-1">
        {state === "loading" && <Loading />}
        {state === "error" && <ErrorBox />}
        {state === "ok" && items.length === 0 && <Empty text="Sin resultados para esa búsqueda." />}
        {items.length > 0 && (
          <ul className="flex flex-col">
            {items.map((p) => {
              const base = p.udms?.find((u) => u.esBase)?.udm?.codigo;
              return (
                <li key={p.id} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface-2">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft">
                    <Icon name="package" size={15} className="text-brand" />
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[14px] font-semibold text-text-primary">{p.nombre}</span>
                    <span className="truncate text-[12px] text-text-tertiary">
                      SKU {p.sku}{p.categoria ? ` · ${p.categoria.nombre}` : ""}{base ? ` · UDM ${base}` : ""}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}

/* ───────────────────────── tipos backend ───────────────────────── */

type Bodega = { id: string; codigo: string; nombre: string; ciudad: string | null; esPrincipal: boolean };
type Saldo = { id: string; productoId: string; bodegaId: string; cantidad: string | number; costoPromedio: string | number; producto: Producto; bodega: Bodega };
type Movimiento = { id: string; tipo: string; cantidad: string | number; costoUnitario: string | number; creadoEn: string; nota: string | null; bodega: { nombre: string } };
type Alerta = { id: string; sku: string; nombre: string; categoria: string | null; udmBase: string | null; stockTotal: number; stockMinimo: number; faltante: number };

/* ───────────────────────── Inventario · Resumen ───────────────────────── */

function InventarioResumen({ pathname }: { pathname: string }) {
  const api = useApi();
  const { can } = useAuth();
  const verCosto = can(PERM.INV_COST_READ);
  const [saldos, setSaldos] = useState<Saldo[] | null>(null);
  const [alertas, setAlertas] = useState<Alerta[] | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const [s, a] = await Promise.all([
          api<Saldo[]>("/inventario/existencias"),
          api<Alerta[]>("/inventario/alertas/reorden"),
        ]);
        setSaldos(s);
        setAlertas(a);
      } catch { setErr(true); }
    })();
  }, [api]);

  const valor = (saldos ?? []).reduce((acc, s) => acc + Number(s.cantidad) * Number(s.costoPromedio), 0);
  const productos = new Set((saldos ?? []).map((s) => s.productoId)).size;
  const unidades = (saldos ?? []).reduce((acc, s) => acc + Number(s.cantidad), 0);

  return (
    <>
      <PageHead pathname={pathname} />
      {err && <ErrorBox />}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {verCosto && <Stat icon="boxes" label="Inventario valorizado" value={money(valor)} tone="brand" />}
        <Stat icon="package" label="Productos en catálogo" value={num(productos)} tone="accent" />
        <Stat icon="layers" label="Unidades en stock (UDM base)" value={num(unidades)} tone="success" />
        <Stat icon="gauge" label="Alertas de reorden" value={num(alertas?.length ?? 0)} tone="warning" />
      </section>
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="Productos bajo el mínimo" icon="gauge">
          {!alertas ? <Loading /> : (
            <Table
              cols={[{ key: "nombre", label: "Producto" }, { key: "stock", label: "Stock", align: "right" }, { key: "min", label: "Mínimo", align: "right" }, { key: "estado", label: "Estado", badge: true }]}
              rows={alertas.slice(0, 6).map((a) => ({ nombre: a.nombre, stock: num(a.stockTotal), min: num(a.stockMinimo), estado: "Bajo" }))}
            />
          )}
        </Card>
        <ProductSearchPanel />
      </section>
    </>
  );
}

/* ───────────────────────── Inventario · Productos ───────────────────────── */

/* ───────────────────────── cargue masivo del catálogo ───────────────────────── */

type FilaImport = {
  sku: string; nombre?: string; categoria?: string; udm?: string; codigoBarras?: string;
  precioVenta?: number; costo?: number; stockInicial?: number; bodega?: string;
  stockMinimo?: number; iva?: string;
};
type ResultadoFila = { fila: number; sku: string; nombre: string; accion: "crear" | "actualizar" | "error"; motivo?: string; avisos: string[] };
type InformeImport = {
  aplicado: boolean;
  resumen: { total: number; crear: number; actualizar: number; errores: number; avisos: number; creados?: number; actualizados?: number; categoriasNuevas?: number };
  filas: ResultadoFila[];
};

/** Nombre de columna → campo. Se aceptan los sinónimos que usa la gente. */
const COLUMNAS: Record<string, keyof FilaImport> = {
  sku: "sku", referencia: "sku", ref: "sku", codigointerno: "sku",
  nombre: "nombre", producto: "nombre", descripcion: "nombre",
  categoria: "categoria", linea: "categoria", grupo: "categoria",
  udm: "udm", unidad: "udm", um: "udm", unidadmedida: "udm",
  codigobarras: "codigoBarras", codigodebarras: "codigoBarras", barras: "codigoBarras", ean: "codigoBarras",
  precio: "precioVenta", precioventa: "precioVenta", pvp: "precioVenta", venta: "precioVenta",
  costo: "costo", costounitario: "costo", compra: "costo",
  stock: "stockInicial", stockinicial: "stockInicial", existencia: "stockInicial", existencias: "stockInicial", cantidad: "stockInicial",
  bodega: "bodega", sede: "bodega",
  minimo: "stockMinimo", stockminimo: "stockMinimo", minimostock: "stockMinimo",
  iva: "iva", impuesto: "iva",
};

const normalizarCol = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** "19", "19%", "gravado 19" → GRAVADO_19. Vacío = lo decide el backend. */
function normalizarIva(v: string): string | undefined {
  const s = normalizarCol(v);
  if (!s) return undefined;
  if (s.includes("exento")) return "EXENTO";
  if (s.includes("excluido")) return "EXCLUIDO";
  if (s.includes("19")) return "GRAVADO_19";
  if (s.includes("5")) return "GRAVADO_5";
  if (s === "0") return "EXENTO";
  return undefined;
}

/**
 * Parser del catálogo pegado. Igual criterio que el del extracto bancario:
 * separador `;`, `,` o tabulador, y números en formato colombiano. La primera
 * línea tiene que ser el encabezado — sin él no hay forma de saber cuál columna
 * es el precio y cuál el costo, y confundirlos vende a pérdida.
 */
function parsearCatalogo(texto: string): { filas: FilaImport[]; errores: string[]; columnas: string[] } {
  const errores: string[] = [];
  const lineas = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lineas.length < 2) return { filas: [], errores: ["Pega el encabezado y al menos una fila."], columnas: [] };

  const sep = [";", "\t", ","].map((s) => ({ s, n: (lineas[0].match(new RegExp(`\\${s}`, "g")) ?? []).length }))
    .sort((a, b) => b.n - a.n)[0];
  if (!sep || sep.n === 0) return { filas: [], errores: ["No se reconoce el separador (usa ; , o tabulador)."], columnas: [] };

  const partir = (l: string) => l.split(sep.s).map((c) => c.trim().replace(/^"|"$/g, ""));
  const cabecera = partir(lineas[0]);
  const mapa = cabecera.map((c) => COLUMNAS[normalizarCol(c)]);
  const reconocidas = cabecera.filter((_, i) => mapa[i]);

  if (!mapa.includes("sku")) errores.push("Falta la columna SKU (o Referencia).");
  if (!mapa.includes("nombre")) errores.push("Falta la columna Nombre.");
  if (errores.length) return { filas: [], errores, columnas: reconocidas };

  const filas: FilaImport[] = [];
  lineas.slice(1).forEach((l, i) => {
    const celdas = partir(l);
    const f: FilaImport = { sku: "" };
    mapa.forEach((campo, j) => {
      if (!campo) return;
      const v = celdas[j] ?? "";
      if (campo === "precioVenta" || campo === "costo" || campo === "stockInicial" || campo === "stockMinimo") {
        const n = numeroCo(v);
        if (n !== undefined) f[campo] = n;
      } else if (campo === "iva") {
        f.iva = normalizarIva(v);
      } else {
        f[campo] = v;
      }
    });
    if (!f.sku) { errores.push(`Fila ${i + 2}: sin SKU, se omite.`); return; }
    filas.push(f);
  });

  return { filas, errores, columnas: reconocidas };
}

const PLANTILLA_CATALOGO = aCsv(
  ["sku", "nombre", "categoria", "udm", "codigo_barras", "precio", "costo", "stock", "bodega", "minimo", "iva"],
  [
    ["TUB-PVC-12", "Tubo PVC 1/2\" x 6m", "Fontanería", "UND", "7701234567890", "18.500", "12.000", "40", "YOP", "10", "19"],
    ["CEM-GRIS-50", "Cemento gris 50kg", "Construcción", "UND", "", "39.000", "28.000", "120", "YOP", "20", "19"],
    ["LIB-CUAD-01", "Producto excluido de ejemplo", "Varios", "UND", "", "5.000", "3.000", "0", "", "0", "excluido"],
  ],
);

/**
 * Cargue masivo del catálogo, en dos pasos: primero se VALIDA contra el backend
 * y se muestra qué va a pasar fila por fila, y solo entonces se aplica. Nada
 * toca la base hasta que el usuario ve el informe.
 */
function ImportarCatalogoPanel({ onImportado }: { onImportado: () => void }) {
  const { authFetch } = useAuth();
  const [texto, setTexto] = useState("");
  const [informe, setInforme] = useState<InformeImport | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<"" | "validar" | "aplicar">("");

  const parseado = useMemo(() => (texto.trim() ? parsearCatalogo(texto) : null), [texto]);

  async function enviar(confirmar: boolean) {
    if (!parseado?.filas.length) return;
    setBusy(confirmar ? "aplicar" : "validar"); setErr("");
    try {
      const res = await authFetch("/inventario/productos/importar", {
        method: "POST",
        body: JSON.stringify({ filas: parseado.filas, confirmar }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      const d = (await res.json()) as InformeImport;
      setInforme(d);
      if (confirmar) onImportado();
    } catch (e) {
      setErr((e as Error).message);
    } finally { setBusy(""); }
  }

  const r = informe?.resumen;
  const conProblema = (informe?.filas ?? []).filter((f) => f.accion === "error" || f.avisos.length > 0);

  return (
    <Card title="Importar catálogo desde Excel o CSV" icon="upload" right={
      <button onClick={() => descargarArchivo("plantilla-catalogo.csv", PLANTILLA_CATALOGO)} className="flex items-center gap-1.5 text-[12px] font-semibold text-brand hover:underline">
        <Icon name="download" size={13} /> Descargar plantilla
      </button>
    }>
      <div className="flex flex-col gap-3 p-2">
        <p className="text-[13px] text-text-secondary">
          Exporta tu catálogo a CSV y pégalo aquí (o sube el archivo). La primera línea debe ser el encabezado.
          Manda el <strong>SKU</strong>: si ya existe se actualiza en vez de duplicarse, así que puedes corregir el
          archivo y volver a importarlo. El <strong>stock inicial solo se aplica a productos nuevos</strong>.
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <label className="cursor-pointer rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary hover:bg-surface-2">
            <input type="file" accept=".csv,.txt,text/csv" className="hidden" onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const rd = new FileReader();
              rd.onload = () => { setTexto(String(rd.result)); setInforme(null); };
              rd.readAsText(file, "utf-8");
            }} />
            Subir archivo CSV
          </label>
          {parseado && (
            <span className="text-[12px] text-text-tertiary">
              {num(parseado.filas.length)} filas · columnas reconocidas: {parseado.columnas.join(", ") || "ninguna"}
            </span>
          )}
        </div>

        <textarea
          value={texto}
          onChange={(e) => { setTexto(e.target.value); setInforme(null); }}
          rows={7}
          spellCheck={false}
          placeholder={"sku;nombre;categoria;udm;precio;costo;stock;bodega\nTUB-PVC-12;Tubo PVC 1/2\";Fontanería;UND;18.500;12.000;40;YOP"}
          className="w-full rounded-lg border border-border-default bg-canvas px-3 py-2 font-mono text-[13px] text-text-primary outline-none focus:border-border-focus"
        />

        {parseado?.errores.length ? (
          <div className="flex flex-col gap-1 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text">
            {parseado.errores.slice(0, 6).map((e, i) => <span key={i}>{e}</span>)}
            {parseado.errores.length > 6 && <span>… y {parseado.errores.length - 6} más</span>}
          </div>
        ) : null}
        {err && <div className="rounded-lg bg-error-soft px-3 py-2 text-[13px] font-semibold text-error-text">{err}</div>}

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => void enviar(false)}
            disabled={!parseado?.filas.length || !!busy}
            className="flex items-center gap-1.5 rounded-lg border border-border-default px-4 py-2 text-[14px] font-semibold text-text-primary hover:bg-surface-2 disabled:opacity-50"
          >
            {busy === "validar" ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="search" size={15} />} Validar
          </button>
          {informe && !informe.aplicado && r && r.total - r.errores > 0 && (
            <button
              onClick={() => void enviar(true)}
              disabled={!!busy}
              className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              {busy === "aplicar" ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="upload" size={15} />}
              Importar {num(r.total - r.errores)} {r.total - r.errores === 1 ? "producto" : "productos"}
            </button>
          )}
        </div>

        {r && (
          <>
            <div className="flex flex-wrap gap-2 text-[13px]">
              <span className="rounded-full bg-surface-2 px-2.5 py-1 font-semibold text-text-secondary">{num(r.total)} filas</span>
              <span className="rounded-full bg-success-soft px-2.5 py-1 font-semibold text-success-text">
                {informe!.aplicado ? `${num(r.creados ?? 0)} creados` : `${num(r.crear)} nuevos`}
              </span>
              <span className="rounded-full bg-info-soft px-2.5 py-1 font-semibold text-info-text">
                {informe!.aplicado ? `${num(r.actualizados ?? 0)} actualizados` : `${num(r.actualizar)} se actualizan`}
              </span>
              {r.errores > 0 && <span className="rounded-full bg-error-soft px-2.5 py-1 font-semibold text-error-text">{num(r.errores)} con error</span>}
              {r.avisos > 0 && <span className="rounded-full bg-warning-soft px-2.5 py-1 font-semibold text-warning-text">{num(r.avisos)} con aviso</span>}
              {informe!.aplicado && (r.categoriasNuevas ?? 0) > 0 && (
                <span className="rounded-full bg-surface-2 px-2.5 py-1 font-semibold text-text-secondary">{num(r.categoriasNuevas)} categorías nuevas</span>
              )}
            </div>

            {informe!.aplicado && (
              <div className="flex items-center gap-2 rounded-lg bg-success-soft px-3 py-2 text-[13px] font-semibold text-success-text">
                <Icon name="check" size={15} /> Importación aplicada.
                {r.errores > 0 && " Corrige las filas con error y vuelve a importar el archivo: los SKU ya creados se actualizan, no se duplican."}
              </div>
            )}

            {conProblema.length > 0 && (
              <div className="max-h-72 overflow-auto rounded-lg border border-border-subtle">
                <Table
                  cols={[{ key: "fila", label: "Fila", align: "right" }, { key: "sku", label: "SKU" }, { key: "que", label: "Qué pasa" }]}
                  rows={conProblema.slice(0, 100).map((f) => ({
                    fila: f.fila,
                    sku: <span className="font-mono text-[13px]">{f.sku || "—"}</span>,
                    que: f.accion === "error"
                      ? <span className="font-semibold text-error-text">{f.motivo}</span>
                      : <span className="text-warning-text">{f.avisos.join(" · ")}</span>,
                  }))}
                />
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

/* ───────────────────────── ajuste masivo de precios ───────────────────────── */

type CambioPrecio = { id: string; sku: string; nombre: string; precioActual: string; precioNuevo: string; motivo?: string };
type InformePrecios = {
  aplicado: boolean;
  resumen: { alcanzados: number; cambian: number; omitidos: number; sinCambio: number };
  cambios: CambioPrecio[]; omitidos: CambioPrecio[]; recortada: boolean;
};

/**
 * Reajuste de precios en bloque. Se muestra SIEMPRE la previa antes de aplicar:
 * un cambio de precios se siente en la caja el mismo día y no hay "deshacer".
 */
function AjustePreciosPanel({ onAplicado }: { onAplicado: () => void }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [cats, setCats] = useState<Categoria[]>([]);
  const [f, setF] = useState({ modo: "porcentaje" as "porcentaje" | "margen", valor: "8", categoriaId: "", texto: "", redondearA: "50" });
  const [informe, setInforme] = useState<InformePrecios | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<"" | "previa" | "aplicar">("");

  useEffect(() => { void api<Categoria[]>("/inventario/categorias").then(setCats).catch(() => {}); }, [api]);

  async function enviar(confirmar: boolean) {
    setBusy(confirmar ? "aplicar" : "previa"); setErr("");
    try {
      const res = await authFetch("/inventario/precios/ajuste-masivo", {
        method: "POST",
        body: JSON.stringify({
          modo: f.modo,
          valor: Number(f.valor) || 0,
          categoriaId: f.categoriaId || undefined,
          texto: f.texto.trim() || undefined,
          redondearA: Number(f.redondearA) || 0,
          confirmar,
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setInforme((await res.json()) as InformePrecios);
      if (confirmar) onAplicado();
    } catch (e) {
      setErr((e as Error).message);
    } finally { setBusy(""); }
  }

  const r = informe?.resumen;
  return (
    <Card title="Ajustar precios en bloque" icon="dollar-sign">
      <div className="flex flex-col gap-3 p-2">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-5">
          <div>
            <label className={LABEL}>Cómo</label>
            <select className={FIELD} value={f.modo} onChange={(e) => { setF((s) => ({ ...s, modo: e.target.value as "porcentaje" | "margen" })); setInforme(null); }}>
              <option value="porcentaje">Subir/bajar el precio actual</option>
              <option value="margen">Margen sobre el costo</option>
            </select>
          </div>
          <div>
            <label className={LABEL}>{f.modo === "margen" ? "Margen %" : "Variación %"}</label>
            <input className={FIELD} type="number" step="any" value={f.valor} onChange={(e) => { setF((s) => ({ ...s, valor: e.target.value })); setInforme(null); }} />
          </div>
          <div>
            <label className={LABEL}>Categoría</label>
            <select className={FIELD} value={f.categoriaId} onChange={(e) => { setF((s) => ({ ...s, categoriaId: e.target.value })); setInforme(null); }}>
              <option value="">Todas</option>
              {cats.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </div>
          <div>
            <label className={LABEL}>Filtrar por texto</label>
            <input className={FIELD} value={f.texto} onChange={(e) => { setF((s) => ({ ...s, texto: e.target.value })); setInforme(null); }} placeholder="SKU o nombre" />
          </div>
          <div>
            <label className={LABEL}>Dejar en múltiplos de</label>
            <select className={FIELD} value={f.redondearA} onChange={(e) => { setF((s) => ({ ...s, redondearA: e.target.value })); setInforme(null); }}>
              <option value="0">Sin redondear</option>
              <option value="50">$50</option>
              <option value="100">$100</option>
              <option value="500">$500</option>
              <option value="1000">$1.000</option>
            </select>
          </div>
        </div>

        <p className="text-[12px] text-text-tertiary">
          {f.modo === "margen"
            ? "Precio nuevo = costo promedio × (1 + margen). Es lo que se usa cuando el proveedor sube lista: el costo ya subió solo con las compras y esto le devuelve el margen."
            : "Precio nuevo = precio actual × (1 + variación). Un valor negativo rebaja."}
          {" "}No se tocan los servicios ni los productos inactivos.
        </p>

        {err && <div className="rounded-lg bg-error-soft px-3 py-2 text-[13px] font-semibold text-error-text">{err}</div>}

        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => void enviar(false)} disabled={!!busy} className="flex items-center gap-1.5 rounded-lg border border-border-default px-4 py-2 text-[14px] font-semibold text-text-primary hover:bg-surface-2 disabled:opacity-50">
            {busy === "previa" ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="search" size={15} />} Ver qué cambia
          </button>
          {informe && !informe.aplicado && r && r.cambian > 0 && (
            <button onClick={() => void enviar(true)} disabled={!!busy} className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50">
              {busy === "aplicar" ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Aplicar a {num(r.cambian)} {r.cambian === 1 ? "producto" : "productos"}
            </button>
          )}
          {informe && r && r.cambian > 0 && (
            <button
              onClick={() => descargarArchivo(
                "cambio-de-precios.csv",
                aCsv(["sku", "nombre", "precio_actual", "precio_nuevo"], informe.cambios.map((c) => [c.sku, c.nombre, c.precioActual, c.precioNuevo])),
              )}
              className="flex items-center gap-1.5 text-[13px] font-semibold text-brand hover:underline"
            >
              <Icon name="download" size={13} /> Bajar la lista
            </button>
          )}
        </div>

        {r && (
          <>
            <div className="flex flex-wrap gap-2 text-[13px]">
              <span className="rounded-full bg-surface-2 px-2.5 py-1 font-semibold text-text-secondary">{num(r.alcanzados)} en el filtro</span>
              <span className={`rounded-full px-2.5 py-1 font-semibold ${informe!.aplicado ? "bg-success-soft text-success-text" : "bg-info-soft text-info-text"}`}>
                {informe!.aplicado ? `${num(r.cambian)} actualizados` : `${num(r.cambian)} cambian`}
              </span>
              {r.sinCambio > 0 && <span className="rounded-full bg-surface-2 px-2.5 py-1 font-semibold text-text-tertiary">{num(r.sinCambio)} quedan igual</span>}
              {r.omitidos > 0 && <span className="rounded-full bg-warning-soft px-2.5 py-1 font-semibold text-warning-text">{num(r.omitidos)} omitidos</span>}
            </div>

            {informe!.recortada && (
              <p className="text-[12px] text-warning-text">La tabla muestra los primeros 300; el ajuste se aplica a los {num(r.cambian)}.</p>
            )}

            {informe!.cambios.length > 0 && (
              <div className="max-h-80 overflow-auto rounded-lg border border-border-subtle">
                <Table
                  cols={[{ key: "sku", label: "SKU" }, { key: "nombre", label: "Producto" }, { key: "antes", label: "Antes", align: "right" }, { key: "despues", label: "Después", align: "right" }, { key: "dif", label: "Variación", align: "right" }]}
                  rows={informe!.cambios.map((c) => {
                    const antes = Number(c.precioActual); const desp = Number(c.precioNuevo);
                    const pct = antes > 0 ? ((desp - antes) / antes) * 100 : 0;
                    return {
                      sku: <span className="font-mono text-[13px]">{c.sku}</span>,
                      nombre: c.nombre,
                      antes: money(antes),
                      despues: <span className="font-semibold text-text-primary">{money(desp)}</span>,
                      dif: <span className={pct >= 0 ? "text-success-text" : "text-error-text"}>{pct >= 0 ? "+" : ""}{pct.toFixed(1)}%</span>,
                    };
                  })}
                />
              </div>
            )}

            {informe!.omitidos.length > 0 && (
              <details className="rounded-lg border border-border-subtle p-2">
                <summary className="cursor-pointer text-[13px] font-semibold text-text-secondary">Ver los {num(r.omitidos)} omitidos</summary>
                <div className="mt-2 flex flex-col gap-1 text-[12px] text-text-tertiary">
                  {informe!.omitidos.map((o) => <span key={o.id}>{o.sku} · {o.nombre} — {o.motivo}</span>)}
                </div>
              </details>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function ProductosView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { can } = useAuth();
  const verCosto = can(PERM.INV_COST_READ);
  const [productos, setProductos] = useState<Producto[] | null>(null);
  const [err, setErr] = useState(false);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [importando, setImportando] = useState(false);
  const [precios, setPrecios] = useState(false);
  const [reload, setReload] = useState(0);
  const [editando, setEditando] = useState<Producto | null>(null);
  const [verInactivos, setVerInactivos] = useState(false);

  useEffect(() => {
    setProductos(null);
    void api<Producto[]>(`/inventario/productos${verInactivos ? "?incluirInactivos=1" : ""}`)
      .then(setProductos).catch(() => setErr(true));
  }, [api, reload, verInactivos]);

  const filtered = useMemo(() => {
    let list = [...(productos ?? [])];
    if (q.trim()) {
      const t = q.toLowerCase();
      list = list.filter((p) => p.nombre.toLowerCase().includes(t) || p.sku.toLowerCase().includes(t) || (p.categoria?.nombre ?? "").toLowerCase().includes(t));
    }
    return list;
  }, [productos, q]);

  return (
    <>
      <PageHead pathname={pathname} actions={
        <div className="flex items-center gap-2">
          <span className="mr-1 text-[13px] text-text-tertiary">
            {productos === null ? "Contando…" : `${num(filtered.length)} productos`}
          </span>
          {/* Acciones secundarias agrupadas: a la vista solo queda la principal. */}
          <Dropdown
            width={240}
            trigger={
              <span title="Más acciones" className="flex h-9 w-9 items-center justify-center rounded-full border border-border-default bg-surface text-text-secondary transition-colors hover:bg-surface-2">
                <Icon name="ellipsis" size={16} />
              </span>
            }
          >
            {({ close }) => (
              <div className="flex flex-col">
                {verCosto && (
                  <button onClick={() => { setPrecios((v) => !v); setOpen(false); setImportando(false); close(); }} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-text-primary hover:bg-surface-2">
                    <Icon name="dollar-sign" size={15} className="text-text-tertiary" /> {precios ? "Cerrar ajuste de precios" : "Ajustar precios"}
                  </button>
                )}
                <button onClick={() => { setImportando((v) => !v); setOpen(false); setPrecios(false); close(); }} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-text-primary hover:bg-surface-2">
                  <Icon name="upload" size={15} className="text-text-tertiary" /> {importando ? "Cerrar importación" : "Importar catálogo"}
                </button>
                <div className="my-1 h-px bg-border-subtle" />
                <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-text-primary hover:bg-surface-2">
                  <input type="checkbox" checked={verInactivos} onChange={(e) => setVerInactivos(e.target.checked)} /> Ver descontinuados
                </label>
              </div>
            )}
          </Dropdown>
          <button onClick={() => { setOpen(true); setImportando(false); setPrecios(false); }} className="btn-primary flex items-center gap-1.5 rounded-full px-4">
            <Icon name="plus" size={15} /> Nuevo producto
          </button>
        </div>
      } />
      {err && <ErrorBox />}
      {precios && <AjustePreciosPanel onAplicado={() => setReload((n) => n + 1)} />}
      {importando && <ImportarCatalogoPanel onImportado={() => setReload((n) => n + 1)} />}
      {open && <NuevoProductoForm onClose={() => setOpen(false)} onDone={() => { setOpen(false); setReload((n) => n + 1); }} />}
      {editando && <ProductoEditor producto={editando} onClose={() => { setEditando(null); setReload((n) => n + 1); }} />}
      <Card title="Catálogo" icon="boxes" right={
        <div className="flex items-center gap-2">
          <span className="hidden text-[12px] text-text-tertiary sm:inline">Clic en un producto para editar</span>
          <div className="relative">
            <Icon name="search" size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-tertiary" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filtrar…" className="w-44 rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 pl-8 text-[13px] outline-none focus:border-border-focus" />
          </div>
        </div>
      }>
        {!productos ? <Loading /> : filtered.length === 0 ? <Empty text="Sin productos. Crea el primero con «Nuevo producto»." /> : (
          <Table
            cols={[
              { key: "nombre", label: "Producto" },
              { key: "sku", label: "SKU" },
              { key: "categoria", label: "Categoría" },
              { key: "udm", label: "UDM" },
              { key: "stock", label: "Stock total", align: "right" },
              { key: "min", label: "Mín.", align: "right" },
              ...(verCosto ? [{ key: "valor", label: "Valor", align: "right" as const }] : []),
              { key: "estado", label: "Estado", badge: true },
            ]}
            onRow={(_, i) => setEditando(filtered[i])}
            rows={filtered.map((p) => {
              const min = Number(p.stockMinimo ?? 0);
              const total = Number(p.stockTotal ?? 0);
              return {
                nombre: (
                  <span className="flex items-center gap-1.5">
                    <span className="font-semibold text-text-primary">{p.nombre}</span>
                    {/* Un kit se vende como uno solo pero descuenta otros: sin
                        avisarlo en la lista, su stock "0" parece un error. */}
                    {p.esKit && (
                      <span className="rounded-full bg-brand-soft px-1.5 py-px text-[11px] font-semibold text-brand">Kit</span>
                    )}
                    {p.esServicio && (
                      <span className="rounded-full bg-surface-2 px-1.5 py-px text-[11px] font-semibold text-text-secondary">Servicio</span>
                    )}
                  </span>
                ),
                sku: p.sku,
                categoria: p.categoria?.nombre ?? "—",
                udm: p.udms?.find((u) => u.esBase)?.udm?.codigo ?? "—",
                stock: num(total),
                min: num(min),
                ...(verCosto ? { valor: money(p.valor ?? 0) } : {}),
                estado: p.activo === false ? "Inactivo" : total <= min ? "Bajo" : "OK",
              };
            })}
          />
        )}
      </Card>
    </>
  );
}

function NuevoProductoForm({ onDone, onClose }: { onDone: () => void; onClose: () => void }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [udms, setUdms] = useState<Udm[]>([]);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [bodegas, setBodegas] = useState<Bodega[]>([]);
  const [f, setF] = useState({ sku: "", nombre: "", categoriaId: "", udmId: "", codigoBarras: "", precioVenta: "", stockMinimo: "", stockInicial: "", bodegaInicialId: "", costoInicial: "" });
  const [nuevaCat, setNuevaCat] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  useEffect(() => {
    void Promise.all([
      api<Udm[]>("/inventario/udms"),
      api<Categoria[]>("/inventario/categorias"),
      api<Bodega[]>("/inventario/bodegas"),
    ]).then(([u, c, b]) => {
      setUdms(u); setCategorias(c); setBodegas(b);
      setF((s) => ({ ...s, udmId: u.find((x) => x.codigo === "UND")?.id ?? u[0]?.id ?? "", bodegaInicialId: b[0]?.id ?? "" }));
    }).catch(() => {});
  }, [api]);

  async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await authFetch(path, { method: "POST", body: JSON.stringify(body) });
    if (!res.ok) throw new Error(await mensajeError(res));
    return res.json() as Promise<T>;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!f.sku.trim() || !f.nombre.trim() || !f.udmId) { setMsg({ ok: false, text: "SKU, nombre y UDM base son obligatorios." }); return; }
    setBusy(true); setMsg(null);
    try {
      let categoriaId = f.categoriaId;
      if (nuevaCat.trim()) {
        const cat = await post<Categoria>("/inventario/categorias", { nombre: nuevaCat.trim() });
        categoriaId = cat.id;
      }
      const stockInicial = Number(f.stockInicial) || 0;
      const body: Record<string, unknown> = {
        sku: f.sku.trim(),
        nombre: f.nombre.trim(),
        udms: [{ udmId: f.udmId, factor: 1, esBase: true }],
        stockMinimo: Number(f.stockMinimo) || 0,
      };
      if (categoriaId) body.categoriaId = categoriaId;
      if (Number(f.precioVenta) > 0) body.precioVenta = Number(f.precioVenta);
      if (f.codigoBarras.trim()) body.codigoBarras = f.codigoBarras.trim();
      if (stockInicial > 0) {
        body.stockInicial = stockInicial;
        body.bodegaInicialId = f.bodegaInicialId;
        body.costoInicial = Number(f.costoInicial) || 0;
      }
      await post("/inventario/productos", body);
      setMsg({ ok: true, text: "Producto creado." });
      setTimeout(onDone, 500);
    } catch (e) {
      setMsg({ ok: false, text: `No se pudo crear: ${(e as Error).message}` });
    } finally { setBusy(false); }
  }

  return (
    <SheetCard onClose={onClose} title="Nuevo producto" icon="package-plus">
      <form onSubmit={submit} className="flex flex-col gap-4 p-2">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className={LABEL}>SKU *</label>
            <input className={FIELD} value={f.sku} onChange={set("sku")} placeholder="MART-CARP-16" />
          </div>
          <div>
            <label className={LABEL}>Nombre *</label>
            <input className={FIELD} value={f.nombre} onChange={set("nombre")} placeholder="Martillo carpintero 16oz" />
          </div>
          <div>
            <label className={LABEL}>Categoría</label>
            <select className={FIELD} value={f.categoriaId} onChange={set("categoriaId")} disabled={!!nuevaCat.trim()}>
              <option value="">— Sin categoría —</option>
              {categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </div>
          <div>
            <label className={LABEL}>… o crear categoría nueva</label>
            <input className={FIELD} value={nuevaCat} onChange={(e) => setNuevaCat(e.target.value)} placeholder="Ej. Cerrajería" />
          </div>
          <div>
            <label className={LABEL}>UDM base *</label>
            <select className={FIELD} value={f.udmId} onChange={set("udmId")}>
              {udms.map((u) => <option key={u.id} value={u.id}>{u.codigo} · {u.nombre}</option>)}
            </select>
          </div>
          <div>
            <label className={LABEL}>Precio de venta (sin IVA)</label>
            <input className={FIELD} type="number" min="0" step="any" value={f.precioVenta} onChange={set("precioVenta")} placeholder="0" />
          </div>
          <div>
            <label className={LABEL}>Código de barras</label>
            <input className={FIELD} value={f.codigoBarras} onChange={set("codigoBarras")} placeholder="Opcional" />
          </div>
          <div>
            <label className={LABEL}>Stock mínimo</label>
            <input className={FIELD} type="number" min="0" step="any" value={f.stockMinimo} onChange={set("stockMinimo")} placeholder="0" />
          </div>
        </div>
        <div className="rounded-lg border border-border-subtle bg-canvas p-3">
          <p className="mb-3 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary"><Icon name="boxes" size={14} className="text-brand" /> Carga inicial (opcional)</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className={LABEL}>Cantidad inicial</label>
              <input className={FIELD} type="number" min="0" step="any" value={f.stockInicial} onChange={set("stockInicial")} placeholder="0" />
            </div>
            <CampoBodega bodegas={bodegas} value={f.bodegaInicialId} onChange={(id) => setF((s) => ({ ...s, bodegaInicialId: id }))} />
            <div>
              <label className={LABEL}>Costo unitario</label>
              <input className={FIELD} type="number" min="0" step="any" value={f.costoInicial} onChange={set("costoInicial")} placeholder="0" />
            </div>
          </div>
        </div>
        {msg && (
          <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
            <Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}
          </div>
        )}
        <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
          {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Crear producto
        </button>
      </form>
    </SheetCard>
  );
}

/* ───────────────────────── Inventario · Existencias + Kardex ───────────────────────── */

type PiezaKit = {
  productoComponenteId: string;
  cantidad: string;
  producto: { id: string; sku: string; nombre: string; esServicio: boolean; activo: boolean };
  stock?: string;
};

/**
 * Kit / combo (RF-INV-04): qué piezas se descuentan al vender este producto.
 *
 * La lista se edita entera y se guarda de una: el endpoint REEMPLAZA la
 * anterior, así que no hay estados a medias (un kit con la mitad de las piezas
 * guardadas no se puede vender bien). Vaciarla deja de ser kit.
 *
 * Las mismas reglas que aplica el backend se avisan aquí ANTES de guardar, para
 * no mandar al usuario a por un 400: nada de kits dentro de kits, nada de piezas
 * con número de serie, y un kit no puede manejar lote ni serie él mismo.
 */
function PanelKit({ producto, bodegaId }: { producto: Producto; bodegaId: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [piezas, setPiezas] = useState<PiezaKit[] | null>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Producto[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sucio, setSucio] = useState(false);

  const cargar = useCallback(() => {
    const qs = bodegaId ? `?bodegaId=${bodegaId}` : "";
    void api<PiezaKit[]>(`/inventario/productos/${producto.id}/kit${qs}`)
      .then((d) => { setPiezas(d); setSucio(false); })
      .catch(() => setPiezas([]));
  }, [api, producto.id, bodegaId]);

  useEffect(() => { cargar(); }, [cargar]);

  useEffect(() => {
    if (!q.trim()) { setHits([]); return; }
    const t = setTimeout(() => {
      void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`)
        .then(setHits).catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [q, api]);

  /** Un producto que no puede ser pieza: se dice por qué en vez de dejar probar. */
  function vetoPieza(p: Producto): string | null {
    if (p.id === producto.id) return "es este mismo producto";
    if (p.manejaSerie) return "maneja series";
    if (p.esKit) return "ya es un kit";
    if (piezas?.some((x) => x.productoComponenteId === p.id)) return "ya está en la lista";
    return null;
  }

  function agregar(p: Producto) {
    const veto = vetoPieza(p);
    if (veto) { setMsg({ ok: false, text: `No se puede agregar ${p.nombre}: ${veto}.` }); return; }
    setPiezas((s) => [...(s ?? []), {
      productoComponenteId: p.id,
      cantidad: "1",
      producto: { id: p.id, sku: p.sku, nombre: p.nombre, esServicio: p.esServicio === true, activo: true },
    }]);
    setSucio(true); setQ(""); setHits([]); setMsg(null);
  }

  async function guardar() {
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/productos/${producto.id}/kit`, {
        method: "POST",
        body: JSON.stringify({
          componentes: (piezas ?? []).map((x) => ({
            productoComponenteId: x.productoComponenteId,
            cantidad: Number(x.cantidad) || 0,
          })),
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({
        ok: true,
        text: piezas?.length
          ? `Kit guardado con ${piezas.length} ${piezas.length === 1 ? "pieza" : "piezas"}.`
          : "Lista vacía: este producto deja de ser un kit.",
      });
      cargar();
    } catch (e) {
      setMsg({ ok: false, text: mensajeDeError(e, "No se pudo guardar el kit.") });
    } finally { setBusy(false); }
  }

  // Un kit no entra al kardex, así que su propia trazabilidad nunca se movería.
  const impedimento =
    producto.esServicio ? "Un servicio no puede ser un kit: no tiene existencias que descontar."
      : producto.manejaLote || producto.manejaSerie
        ? "Este producto maneja lote o serie. Un kit no entra al inventario —lo hacen sus piezas—, así que la trazabilidad va en ellas."
        : null;

  /** Cuántos kits salen con lo que hay hoy: manda la pieza más escasa. */
  const armables = (() => {
    const exigen = (piezas ?? []).filter((x) => !x.producto.esServicio && Number(x.cantidad) > 0);
    if (!exigen.length || !bodegaId || exigen.some((x) => x.stock === undefined)) return null;
    return Math.min(...exigen.map((x) => Math.floor(Number(x.stock ?? 0) / Number(x.cantidad))));
  })();

  return (
    <section className="rounded-lg border border-border-subtle p-3">
      <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary">
        <Icon name="boxes" size={14} className="text-brand" /> Kit / combo
      </p>

      {impedimento ? (
        <p className="rounded-md bg-info-soft px-2.5 py-2 text-[12px] text-info-text">{impedimento}</p>
      ) : (
        <>
          <p className="mb-2 text-[12px] text-text-tertiary">
            Al vender este producto se descuentan del inventario las piezas de abajo, no él.
            La factura sigue mostrando una sola línea con el kit y su precio.
          </p>

          {piezas === null ? <Loading /> : (
            <div className="flex flex-col gap-1.5">
              {piezas.length === 0 && (
                <span className="text-[13px] text-text-tertiary">Sin piezas: hoy se vende como un producto normal.</span>
              )}
              {piezas.map((x, i) => (
                <div key={x.productoComponenteId} className="flex items-center gap-2 rounded-md bg-canvas px-2.5 py-1.5">
                  <Icon name={x.producto.esServicio ? "wrench" : "package"} size={13} className="shrink-0 text-brand" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] text-text-primary">{x.producto.nombre}</p>
                    <p className="font-mono text-[11px] text-text-tertiary">
                      {x.producto.sku}
                      {x.producto.esServicio && " · servicio, no descuenta stock"}
                      {x.stock !== undefined && !x.producto.esServicio && ` · hay ${num(x.stock)}`}
                    </p>
                  </div>
                  <input
                    type="number" min="0" step="any" value={x.cantidad}
                    onChange={(e) => {
                      const v = e.target.value;
                      setPiezas((s) => (s ?? []).map((y, j) => (j === i ? { ...y, cantidad: v } : y)));
                      setSucio(true);
                    }}
                    className={`${FIELD} w-20 py-1 text-right`}
                    aria-label={`Cantidad de ${x.producto.nombre} por kit`}
                  />
                  <span className="text-[12px] text-text-tertiary">por kit</span>
                  <button
                    onClick={() => { setPiezas((s) => (s ?? []).filter((_, j) => j !== i)); setSucio(true); }}
                    className="text-text-tertiary hover:text-error-text" aria-label={`Quitar ${x.producto.nombre}`}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="relative mt-2">
            <label className={LABEL}>Agregar pieza</label>
            <input
              className={FIELD} value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="Busca por nombre o SKU…"
            />
            {hits.length > 0 && (
              <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                {hits.map((p) => {
                  const veto = vetoPieza(p);
                  return (
                    <li key={p.id}>
                      <button
                        type="button" onClick={() => agregar(p)} disabled={!!veto}
                        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2 disabled:opacity-45"
                      >
                        <Icon name="package" size={13} className="text-brand" />
                        <span className="min-w-0 flex-1 truncate text-text-primary">{p.nombre}</span>
                        <span className="text-[12px] text-text-tertiary">{veto ?? p.sku}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {armables !== null && (
            <p className="mt-2 rounded-md bg-canvas px-2.5 py-1.5 text-[12px] text-text-secondary">
              Con las existencias de esta bodega se pueden armar{" "}
              <strong className="text-text-primary">{num(armables)}</strong>{" "}
              {armables === 1 ? "kit" : "kits"} · manda la pieza más escasa.
            </p>
          )}

          {msg && (
            <p className={`mt-2 text-[13px] ${msg.ok ? "text-success-text" : "text-error-text"}`}>{msg.text}</p>
          )}

          <button
            onClick={() => void guardar()} disabled={busy || !sucio}
            className="mt-2 flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
          >
            <Icon name={busy ? "loader" : "check"} size={15} className={busy ? "animate-spin" : ""} />
            {sucio ? "Guardar kit" : "Sin cambios"}
          </button>
        </>
      )}
    </section>
  );
}

/**
 * Foto del producto: subir, reemplazar y quitar.
 *
 * La imagen se reduce en el navegador antes de salir (ver `reducirImagen`), así
 * que lo que viaja son unos 30 KB y no los 4 MB que suelta un teléfono. El tope
 * del servidor son 2 MB y comprueba la FIRMA de los bytes, no la extensión.
 */
function PanelImagen({ producto }: { producto: Producto }) {
  const { authFetch } = useAuth();
  const [version, setVersion] = useState(0);
  const [tiene, setTiene] = useState(!!producto.imagenArchivo);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function subir(archivo: File) {
    setBusy(true); setMsg(null);
    try {
      if (!archivo.type.startsWith("image/")) throw new Error("Elige una imagen (JPG, PNG o WEBP)");
      const reducida = await reducirImagen(archivo);
      const cuerpo = new FormData();
      cuerpo.append("archivo", reducida, "producto.jpg");
      // Sin `content-type` a mano: lo pone el navegador con el `boundary`, y
      // escribirlo sin él deja al servidor sin saber dónde empieza cada parte.
      const res = await authFetch(`/inventario/productos/${producto.id}/imagen`, { method: "POST", body: cuerpo });
      if (!res.ok) throw new Error(await mensajeError(res));
      setTiene(true);
      setVersion((v) => v + 1);
      setMsg({ ok: true, text: `Foto guardada (${Math.round(reducida.size / 1024)} KB).` });
    } catch (e) {
      setMsg({ ok: false, text: mensajeDeError(e, "No se pudo subir la foto.") });
    } finally { setBusy(false); }
  }

  async function quitar() {
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/productos/${producto.id}/imagen`, { method: "DELETE" });
      if (!res.ok) throw new Error(await mensajeError(res));
      setTiene(false); setVersion((v) => v + 1);
      setMsg({ ok: true, text: "Foto quitada." });
    } catch (e) {
      setMsg({ ok: false, text: mensajeDeError(e, "No se pudo quitar la foto.") });
    } finally { setBusy(false); }
  }

  return (
    <section className="rounded-lg border border-border-subtle p-3">
      <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary">
        <Icon name="package" size={14} className="text-brand" /> Foto
      </p>
      <div className="flex items-start gap-3">
        {tiene ? (
          <ImagenProducto productoId={producto.id} version={version} alt={producto.nombre} className="h-24 w-24 shrink-0 border border-border-subtle" />
        ) : (
          <span className="flex h-24 w-24 shrink-0 items-center justify-center rounded-md border border-dashed border-border-default bg-surface-2">
            <Icon name="package" size={22} className="text-text-tertiary opacity-40" />
          </span>
        )}
        <div className="flex flex-1 flex-col gap-2">
          <p className="text-[12px] text-text-tertiary">
            Se ve en el buscador del punto de venta y en el carrito. Se reduce sola antes de subir.
          </p>
          <div className="flex flex-wrap gap-2">
            <label className={`cursor-pointer rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover ${busy ? "pointer-events-none opacity-60" : ""}`}>
              {busy ? "Subiendo…" : tiene ? "Cambiar foto" : "Subir foto"}
              <input
                type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void subir(f); e.target.value = ""; }}
              />
            </label>
            {tiene && (
              <button onClick={() => void quitar()} disabled={busy} className="rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary hover:bg-surface-2 disabled:opacity-60">
                Quitar
              </button>
            )}
          </div>
          {msg && <p className={`text-[13px] ${msg.ok ? "text-success-text" : "text-error-text"}`}>{msg.text}</p>}
        </div>
      </div>
    </section>
  );
}

/** Editor de un producto existente: datos + precio, unidades (UDM) y stock/ajuste por bodega. */
function ProductoEditor({ producto, onClose }: { producto: Producto; onClose: () => void }) {
  const api = useApi();
  const { authFetch, can } = useAuth();
  const verCosto = can(PERM.INV_COST_READ);

  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [udms, setUdms] = useState<Udm[]>([]);
  const [bodegas, setBodegas] = useState<Bodega[]>([]);
  const [saldos, setSaldos] = useState<Saldo[] | null>(null);
  const [udmsProd, setUdmsProd] = useState(producto.udms ?? []);
  const baseUdmId = udmsProd.find((u) => u.esBase)?.udm?.id ?? "";

  const [f, setF] = useState({
    nombre: producto.nombre,
    categoriaId: producto.categoria?.id ?? producto.categoriaId ?? "",
    precioVenta: producto.precioVenta != null ? String(Number(producto.precioVenta)) : "",
    stockMinimo: producto.stockMinimo != null ? String(Number(producto.stockMinimo)) : "",
    codigoBarras: producto.codigoBarras ?? "",
    activo: producto.activo !== false,
    pesable: producto.pesable === true,
    esServicio: producto.esServicio === true,
    manejaLote: producto.manejaLote === true,
    manejaSerie: producto.manejaSerie === true,
  });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [nu, setNu] = useState({ udmId: "", factor: "" });
  const [codigos, setCodigos] = useState<Array<{ id: string; codigo: string; udm: { codigo: string } | null }>>([]);
  const [nuevoCodigo, setNuevoCodigo] = useState({ codigo: "", udmId: "" });
  const [aj, setAj] = useState({ bodegaId: "", signo: "POSITIVO", cantidad: "", udmId: "", costoUnitario: "", motivo: "" });

  const cargarSaldos = () => {
    void api<Saldo[]>("/inventario/existencias")
      .then((s) => setSaldos(s.filter((x) => x.productoId === producto.id)))
      .catch(() => setSaldos([]));
  };
  const cargarCodigos = () => {
    void api<Array<{ id: string; codigo: string; udm: { codigo: string } | null }>>(`/inventario/productos/${producto.id}/codigos`).then(setCodigos).catch(() => setCodigos([]));
  };

  useEffect(() => {
    void Promise.all([
      api<Categoria[]>("/inventario/categorias"),
      api<Udm[]>("/inventario/udms"),
      api<Bodega[]>("/inventario/bodegas"),
    ]).then(([c, u, b]) => {
      setCategorias(c); setUdms(u); setBodegas(b);
      setAj((s) => ({ ...s, bodegaId: b[0]?.id ?? "", udmId: baseUdmId }));
    }).catch(() => {});
    cargarSaldos();
    cargarCodigos();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, producto.id]);

  async function agregarCodigo() {
    if (!nuevoCodigo.codigo.trim()) { setMsg({ ok: false, text: "Ingresa el código de barras." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/productos/${producto.id}/codigos`, { method: "POST", body: JSON.stringify({ codigo: nuevoCodigo.codigo.trim(), udmId: nuevoCodigo.udmId || undefined }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setNuevoCodigo({ codigo: "", udmId: "" }); cargarCodigos();
      setMsg({ ok: true, text: "Código agregado." });
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }
  async function quitarCodigo(codigoId: string) {
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/productos/${producto.id}/codigos/${codigoId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await mensajeError(res));
      cargarCodigos();
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  async function guardarDatos() {
    setBusy(true); setMsg(null);
    try {
      const body: Record<string, unknown> = {
        nombre: f.nombre.trim(),
        categoriaId: f.categoriaId,
        codigoBarras: f.codigoBarras.trim(),
        stockMinimo: Number(f.stockMinimo) || 0,
        activo: f.activo,
        pesable: f.pesable,
        esServicio: f.esServicio,
        manejaLote: f.manejaLote,
        manejaSerie: f.manejaSerie,
      };
      if (f.precioVenta !== "") body.precioVenta = Number(f.precioVenta) || 0;
      const res = await authFetch(`/inventario/productos/${producto.id}`, { method: "PATCH", body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: "Cambios guardados." });
    } catch (e) { setMsg({ ok: false, text: `No se pudo guardar: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  async function agregarUdm() {
    if (!nu.udmId || !(Number(nu.factor) > 0)) { setMsg({ ok: false, text: "Elige la unidad y un factor mayor a 0." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/productos/${producto.id}/udms`, { method: "POST", body: JSON.stringify({ udmId: nu.udmId, factor: Number(nu.factor) }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      const udm = udms.find((u) => u.id === nu.udmId);
      setUdmsProd((s) => [...s.filter((x) => x.udm.id !== nu.udmId), { esBase: false, factor: Number(nu.factor), udm: { id: nu.udmId, codigo: udm?.codigo ?? "?", nombre: udm?.nombre ?? "" } }]);
      setNu({ udmId: "", factor: "" });
      setMsg({ ok: true, text: "Unidad guardada." });
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  async function quitarUdm(udmId: string) {
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/productos/${producto.id}/udms/${udmId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await mensajeError(res));
      setUdmsProd((s) => s.filter((x) => x.udm.id !== udmId));
    } catch (e) { setMsg({ ok: false, text: `No se pudo eliminar: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  async function ajustar() {
    if (!aj.bodegaId || !aj.udmId || !(Number(aj.cantidad) > 0) || !aj.motivo.trim()) { setMsg({ ok: false, text: "Bodega, unidad, cantidad (>0) y motivo son obligatorios." }); return; }
    setBusy(true); setMsg(null);
    try {
      const body: Record<string, unknown> = { productoId: producto.id, bodegaId: aj.bodegaId, udmId: aj.udmId, cantidad: Number(aj.cantidad), signo: aj.signo, motivo: aj.motivo.trim() };
      if (aj.costoUnitario !== "") body.costoUnitario = Number(aj.costoUnitario) || 0;
      const res = await authFetch("/inventario/ajustes", { method: "POST", body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setAj((s) => ({ ...s, cantidad: "", costoUnitario: "", motivo: "" }));
      setMsg({ ok: true, text: "Stock ajustado (kardex)." });
      cargarSaldos();
    } catch (e) { setMsg({ ok: false, text: `No se pudo ajustar: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  const udmSelId = aj.udmId || baseUdmId;
  const udmDisponibles = udms.filter((u) => !udmsProd.some((x) => x.udm.id === u.id));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/45 p-4" onClick={onClose}>
      <div className="my-4 flex w-full max-w-lg flex-col gap-4 rounded-xl border border-border-subtle bg-surface p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-[15px] font-bold text-text-primary">{producto.nombre}</h3>
            <p className="text-[12px] text-text-tertiary">SKU {producto.sku}</p>
          </div>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <section className="rounded-lg border border-border-subtle p-3">
          <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary"><Icon name="sliders-horizontal" size={14} className="text-brand" /> Datos y precio</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={LABEL}>Nombre</label>
              <input className={FIELD} value={f.nombre} onChange={(e) => setF((s) => ({ ...s, nombre: e.target.value }))} />
            </div>
            <div>
              <label className={LABEL}>Categoría</label>
              <select className={FIELD} value={f.categoriaId} onChange={(e) => setF((s) => ({ ...s, categoriaId: e.target.value }))}>
                <option value="">— Sin categoría —</option>
                {categorias.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL}>Precio de venta (sin IVA)</label>
              <input className={FIELD} type="number" min="0" step="any" value={f.precioVenta} onChange={(e) => setF((s) => ({ ...s, precioVenta: e.target.value }))} />
            </div>
            <div>
              <label className={LABEL}>Stock mínimo</label>
              <input className={FIELD} type="number" min="0" step="any" value={f.stockMinimo} onChange={(e) => setF((s) => ({ ...s, stockMinimo: e.target.value }))} />
            </div>
            <div>
              <label className={LABEL}>Código de barras</label>
              <input className={FIELD} value={f.codigoBarras} onChange={(e) => setF((s) => ({ ...s, codigoBarras: e.target.value }))} placeholder="Opcional" />
            </div>
          </div>
          <label className="mt-3 flex items-center gap-2 text-[14px] text-text-secondary">
            <input type="checkbox" checked={f.activo} onChange={(e) => setF((s) => ({ ...s, activo: e.target.checked }))} className="h-4 w-4 rounded border-border-default" /> Producto activo (disponible para vender)
          </label>
          <label className="mt-2 flex items-center gap-2 text-[14px] text-text-secondary">
            <input type="checkbox" checked={f.pesable} onChange={(e) => setF((s) => ({ ...s, pesable: e.target.checked }))} className="h-4 w-4 rounded border-border-default" /> Producto a granel (se vende por peso/báscula)
          </label>
          <label className="mt-2 flex items-center gap-2 text-[14px] text-text-secondary">
            <input type="checkbox" checked={f.esServicio} onChange={(e) => setF((s) => ({ ...s, esServicio: e.target.checked, manejaLote: e.target.checked ? false : s.manejaLote, manejaSerie: e.target.checked ? false : s.manejaSerie }))} className="h-4 w-4 rounded border-border-default" /> Es un servicio (mano de obra, instalación, domicilio): no tiene existencias
          </label>
          <label className={`mt-2 flex items-center gap-2 text-[14px] text-text-secondary ${f.esServicio ? "opacity-50" : ""}`}>
            <input type="checkbox" disabled={f.esServicio} checked={f.manejaLote} onChange={(e) => setF((s) => ({ ...s, manejaLote: e.target.checked }))} className="h-4 w-4 rounded border-border-default" /> Maneja lote (vencimiento y origen del empaque)
          </label>
          <label className={`mt-2 flex items-center gap-2 text-[14px] text-text-secondary ${f.esServicio ? "opacity-50" : ""}`}>
            <input type="checkbox" disabled={f.esServicio} checked={f.manejaSerie} onChange={(e) => setF((s) => ({ ...s, manejaSerie: e.target.checked }))} className="h-4 w-4 rounded border-border-default" /> Maneja número de serie (garantías por unidad)
          </label>
          {f.esServicio && (
            <p className="mt-1.5 text-[12px] text-text-tertiary">
              Un servicio se factura y liquida IVA como cualquier línea, pero nunca toca el inventario. El taller
              factura aquí su mano de obra (por convención, SKU <span className="font-mono">SERV-MO</span>).
            </p>
          )}
          {(f.manejaLote || f.manejaSerie) && (
            <p className="mt-1.5 text-[12px] text-text-tertiary">
              Con esto activo, el POS pedirá {f.manejaSerie ? "las series de cada unidad" : "el lote"} al vender.
              Los lotes y series se cargan en Inventario › Lotes y series.
            </p>
          )}
          <BotonAccion icono="check" textoCargando="Guardando…" cargando={busy} onClick={guardarDatos}
            className="mt-3 flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-hover">
            Guardar datos
          </BotonAccion>
        </section>

        <PanelImagen producto={producto} />

        <PanelKit producto={producto} bodegaId={aj.bodegaId} />

        <section className="rounded-lg border border-border-subtle p-3">
          <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary"><Icon name="package-check" size={14} className="text-brand" /> Códigos de barras</p>
          <p className="mb-2 text-[12px] text-text-tertiary">EAN/UPC del empaque, o el PLU (código corto) que imprime la balanza para productos a granel.</p>
          <div className="flex flex-col gap-1.5">
            {codigos.length === 0 && <span className="text-[13px] text-text-tertiary">Sin códigos registrados.</span>}
            {codigos.map((c) => (
              <div key={c.id} className="flex items-center gap-2 rounded-md bg-canvas px-2.5 py-1.5 text-[14px]">
                <Icon name="package-check" size={13} className="text-brand" />
                <span className="font-mono text-text-primary">{c.codigo}</span>
                {c.udm && <span className="text-[12px] text-text-tertiary">({c.udm.codigo})</span>}
                <button onClick={() => quitarCodigo(c.id)} disabled={busy} className="ml-auto text-text-tertiary hover:text-error-text"><Icon name="x" size={14} /></button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-end gap-2">
            <div className="flex-1">
              <label className={LABEL}>Nuevo código / PLU</label>
              <input className={FIELD} value={nuevoCodigo.codigo} onChange={(e) => setNuevoCodigo((s) => ({ ...s, codigo: e.target.value }))} placeholder="7701234567890 o 00042" />
            </div>
            <div>
              <label className={LABEL}>UDM (opcional)</label>
              <select className={FIELD} value={nuevoCodigo.udmId} onChange={(e) => setNuevoCodigo((s) => ({ ...s, udmId: e.target.value }))}>
                <option value="">—</option>
                {udmsProd.map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}</option>)}
              </select>
            </div>
            <BotonAccion icono="plus" textoCargando="Agregando…" cargando={busy} onClick={agregarCodigo}
              className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover">
              Agregar
            </BotonAccion>
          </div>
        </section>

        <section className="rounded-lg border border-border-subtle p-3">
          <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary"><Icon name="layers" size={14} className="text-brand" /> Unidades de venta / compra</p>
          <div className="flex flex-col gap-1.5">
            {udmsProd.map((u) => (
              <div key={u.udm.id} className="flex items-center gap-2 rounded-md bg-canvas px-2.5 py-1.5 text-[14px]">
                <span className="font-semibold text-text-primary">{u.udm.codigo}</span>
                <span className="text-text-tertiary">{u.udm.nombre}</span>
                <span className="ml-auto text-text-secondary">{u.esBase ? "base ×1" : `×${Number(u.factor)}`}</span>
                {!u.esBase && <button onClick={() => quitarUdm(u.udm.id)} disabled={busy} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={14} /></button>}
              </div>
            ))}
          </div>
          <div className="mt-2 flex items-end gap-2">
            <div className="flex-1">
              <label className={LABEL}>Agregar unidad</label>
              <select className={FIELD} value={nu.udmId} onChange={(e) => setNu((s) => ({ ...s, udmId: e.target.value }))}>
                <option value="">— Elegir —</option>
                {udmDisponibles.map((u) => <option key={u.id} value={u.id}>{u.codigo} · {u.nombre}</option>)}
              </select>
            </div>
            <div className="w-28">
              <label className={LABEL}>= und base</label>
              <input className={FIELD} type="number" min="0" step="any" value={nu.factor} onChange={(e) => setNu((s) => ({ ...s, factor: e.target.value }))} placeholder="12" />
            </div>
            <BotonAccion icono="plus" textoCargando="Agregando…" cargando={busy} onClick={agregarUdm}
              className="flex items-center gap-1.5 rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">
              Agregar
            </BotonAccion>
          </div>
          <p className="mt-1.5 text-[12px] text-text-tertiary">Ej. «caja» = 12 → al vender 1 caja se descuentan 12 en la UDM base.</p>
        </section>

        <section className="rounded-lg border border-border-subtle p-3">
          <p className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary"><Icon name="warehouse" size={14} className="text-brand" /> Stock por bodega</p>
          {!saldos ? <Loading /> : saldos.length === 0 ? <p className="text-[13px] text-text-tertiary">Sin existencias todavía.</p> : (
            <div className="flex flex-col gap-1">
              {saldos.map((s) => (
                <div key={s.id} className="flex items-center gap-2 rounded-md bg-canvas px-2.5 py-1.5 text-[14px]">
                  <span className="font-medium text-text-primary">{s.bodega.nombre}</span>
                  <span className="ml-auto font-semibold text-text-primary">{num(s.cantidad)}</span>
                  {verCosto && <span className="w-24 text-right text-[13px] text-text-tertiary">{money(s.costoPromedio)}</span>}
                </div>
              ))}
            </div>
          )}
          <div className="mt-3 rounded-lg border border-border-subtle bg-canvas p-2.5">
            <p className="mb-2 text-[12px] font-semibold text-text-secondary">Ajustar stock (postea al kardex)</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <CampoBodega label={null} bodegas={bodegas} value={aj.bodegaId} onChange={(id) => setAj((s) => ({ ...s, bodegaId: id }))} />
              <select className={FIELD} value={aj.signo} onChange={(e) => setAj((s) => ({ ...s, signo: e.target.value }))}>
                <option value="POSITIVO">Entrada (+)</option>
                <option value="NEGATIVO">Salida (−)</option>
              </select>
              <select className={FIELD} value={udmSelId} onChange={(e) => setAj((s) => ({ ...s, udmId: e.target.value }))}>
                {udmsProd.map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}</option>)}
              </select>
              <input className={FIELD} type="number" min="0" step="any" value={aj.cantidad} onChange={(e) => setAj((s) => ({ ...s, cantidad: e.target.value }))} placeholder="Cantidad" />
              <input className={FIELD} type="number" min="0" step="any" value={aj.costoUnitario} onChange={(e) => setAj((s) => ({ ...s, costoUnitario: e.target.value }))} placeholder="Costo (opc.)" />
              <input className={`${FIELD} col-span-2 sm:col-span-3`} value={aj.motivo} onChange={(e) => setAj((s) => ({ ...s, motivo: e.target.value }))} placeholder="Motivo del ajuste" />
            </div>
            <BotonAccion icono="check" textoCargando="Aplicando…" cargando={busy} onClick={ajustar}
              className="mt-2 flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
              Aplicar ajuste
            </BotonAccion>
          </div>
        </section>

        {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
      </div>
    </div>
  );
}

function KardexPanel({ producto }: { producto: Producto }) {
  const api = useApi();
  const [movs, setMovs] = useState<Movimiento[] | null>(null);
  useEffect(() => {
    setMovs(null);
    void api<Movimiento[]>(`/inventario/productos/${producto.id}/kardex`).then(setMovs).catch(() => setMovs([]));
  }, [api, producto.id]);

  let saldo = 0;
  const rows = (movs ?? []).map((m) => {
    const entrada = /ENTRADA|POSITIVO|DEVOLUCION|TRASLADO_ENTRADA/.test(m.tipo);
    const cant = Number(m.cantidad);
    const delta = entrada ? Math.abs(cant) : -Math.abs(cant);
    saldo += delta;
    return {
      fecha: new Date(m.creadoEn).toLocaleDateString("es-CO"),
      tipo: m.tipo.replace(/_/g, " "),
      bodega: m.bodega?.nombre ?? "—",
      mov: <span className={delta >= 0 ? "text-success-text" : "text-error-text"}>{delta >= 0 ? "+" : ""}{num(delta)}</span>,
      saldo: num(saldo),
      nota: m.nota ?? "—",
    };
  });

  return (
    <Card title={`Kardex · ${producto.nombre}`} icon="warehouse">
      {!movs ? <Loading /> : (
        <Table
          cols={[{ key: "fecha", label: "Fecha" }, { key: "tipo", label: "Movimiento" }, { key: "bodega", label: "Bodega" }, { key: "mov", label: "Cantidad", align: "right" }, { key: "saldo", label: "Saldo", align: "right" }, { key: "nota", label: "Nota" }]}
          rows={rows.reverse()}
        />
      )}
    </Card>
  );
}

function ExistenciasView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { can } = useAuth();
  const verCosto = can(PERM.INV_COST_READ);
  const [saldos, setSaldos] = useState<Saldo[] | null>(null);
  const [bodegas, setBodegas] = useState<Bodega[]>([]);
  const [bodega, setBodega] = useState("");
  const [sel, setSel] = useState<Producto | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    void Promise.all([api<Saldo[]>("/inventario/existencias"), api<Bodega[]>("/inventario/bodegas")])
      .then(([s, b]) => { setSaldos(s); setBodegas(b); })
      .catch(() => setErr(true));
  }, [api]);

  const filtered = (saldos ?? []).filter((s) => !bodega || s.bodegaId === bodega);

  return (
    <>
      {/* Con una sola bodega el filtro no filtra nada: «Todas» y la única son la misma lista. */}
      <PageHead pathname={pathname} actions={bodegas.length > 1 ? (
        <select value={bodega} onChange={(e) => setBodega(e.target.value)} className="rounded-lg border border-border-subtle bg-surface px-3 py-1.5 text-[13px] text-text-primary outline-none focus:border-border-focus">
          <option value="">Todas las bodegas</option>
          {bodegas.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}
        </select>
      ) : undefined} />
      {err && <ErrorBox />}
      <Card title="Existencias por bodega" icon="warehouse" right={<span className="text-[12px] text-text-tertiary">Clic en una fila para ver el kardex</span>}>
        {!saldos ? <Loading /> : (
          <Table
            cols={[{ key: "producto", label: "Producto" }, { key: "bodega", label: "Bodega" }, { key: "cant", label: "Cantidad", align: "right" }, ...(verCosto ? [{ key: "costo", label: "Costo prom.", align: "right" as const }, { key: "valor", label: "Valor", align: "right" as const }] : [])]}
            onRow={(_, i) => setSel(filtered[i].producto)}
            rows={filtered.map((s) => ({
              producto: <span className="font-semibold text-text-primary">{s.producto.nombre}</span>,
              bodega: s.bodega.nombre,
              cant: num(s.cantidad),
              ...(verCosto ? { costo: money(s.costoPromedio), valor: money(Number(s.cantidad) * Number(s.costoPromedio)) } : {}),
            }))}
          />
        )}
      </Card>
      {sel && <KardexPanel producto={sel} />}
    </>
  );
}

/* ───────────────────────── Inventario · Bodegas ───────────────────────── */

function BodegasView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch, can } = useAuth();
  const verCosto = can(PERM.INV_COST_READ);
  const [bodegas, setBodegas] = useState<Bodega[] | null>(null);
  const [saldos, setSaldos] = useState<Saldo[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ codigo: "", nombre: "", ciudad: "", direccion: "", esPrincipal: false });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([api<Bodega[]>("/inventario/bodegas"), api<Saldo[]>("/inventario/existencias")])
      .then(([b, s]) => { setBodegas(b); setSaldos(s); })
      .catch(() => setBodegas([]));
  }, [api, reload]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!f.codigo.trim() || !f.nombre.trim()) { setMsg({ ok: false, text: "Código y nombre son obligatorios." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/inventario/bodegas", {
        method: "POST",
        body: JSON.stringify({ codigo: f.codigo.trim().toUpperCase(), nombre: f.nombre.trim(), ciudad: f.ciudad.trim() || undefined, direccion: f.direccion.trim() || undefined, esPrincipal: f.esPrincipal }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `Bodega ${f.nombre} creada.` });
      setF({ codigo: "", nombre: "", ciudad: "", direccion: "", esPrincipal: false });
      setReload((n) => n + 1);
      setTimeout(() => { setOpen(false); setMsg(null); }, 700);
    } catch (e) {
      setMsg({ ok: false, text: `No se pudo crear: ${(e as Error).message}` });
    } finally { setBusy(false); }
  }

  const agg = (id: string) => {
    const rows = saldos.filter((s) => s.bodegaId === id);
    return {
      productos: new Set(rows.map((r) => r.productoId)).size,
      valor: rows.reduce((a, r) => a + Number(r.cantidad) * Number(r.costoPromedio), 0),
    };
  };

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nueva bodega"}
        </button>
      } />
      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Nueva bodega" icon="package-plus">
          <form onSubmit={submit} className="flex flex-col gap-4 p-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL}>Código *</label>
                <input className={FIELD} value={f.codigo} onChange={(e) => setF((s) => ({ ...s, codigo: e.target.value }))} placeholder="AGZ" />
              </div>
              <div>
                <label className={LABEL}>Nombre *</label>
                <input className={FIELD} value={f.nombre} onChange={(e) => setF((s) => ({ ...s, nombre: e.target.value }))} placeholder="Aguazul" />
              </div>
              <div>
                <label className={LABEL}>Ciudad</label>
                <input className={FIELD} value={f.ciudad} onChange={(e) => setF((s) => ({ ...s, ciudad: e.target.value }))} placeholder="Aguazul" />
              </div>
              <div>
                <label className={LABEL}>Dirección</label>
                <input className={FIELD} value={f.direccion} onChange={(e) => setF((s) => ({ ...s, direccion: e.target.value }))} placeholder="Cra 10 #5-20" />
              </div>
            </div>
            <label className="flex items-center gap-2 text-[14px] text-text-secondary">
              <input type="checkbox" checked={f.esPrincipal} onChange={(e) => setF((s) => ({ ...s, esPrincipal: e.target.checked }))} className="h-4 w-4 rounded border-border-default" />
              Marcar como bodega principal
            </label>
            {msg && (
              <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                <Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}
              </div>
            )}
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Crear bodega
            </button>
          </form>
        </SheetCard>
      )}
      {!bodegas ? <Loading /> : (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {bodegas.map((b) => {
            const a = agg(b.id);
            return (
              <div key={b.id} className="rounded-xl border border-border-subtle bg-surface p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sidebar-active text-[13px] font-bold text-brand">{b.codigo}</span>
                  <div className="flex-1">
                    <p className="text-[14px] font-bold text-text-primary">{b.nombre}</p>
                    <p className="text-[12px] text-text-tertiary">{b.ciudad ?? "—"}</p>
                  </div>
                  {b.esPrincipal && <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand">Principal</span>}
                </div>
                <div className={`mt-4 grid gap-2 ${verCosto ? "grid-cols-2" : "grid-cols-1"}`}>
                  <div className="rounded-lg bg-canvas p-2.5">
                    <p className="text-[16px] font-bold text-text-primary">{num(a.productos)}</p>
                    <p className="text-[12px] text-text-tertiary">Productos</p>
                  </div>
                  {verCosto && (
                    <div className="rounded-lg bg-canvas p-2.5">
                      <p className="text-[16px] font-bold text-text-primary">{money(a.valor)}</p>
                      <p className="text-[12px] text-text-tertiary">Valorizado</p>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}

/* ───────────────────────── Inventario · Ajustes (mutación real) ───────────────────────── */

function AjustesView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [bodegas, setBodegas] = useState<Bodega[]>([]);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [prod, setProd] = useState<Producto | null>(null);
  const [bodegaId, setBodegaId] = useState("");
  const [signo, setSigno] = useState<"POSITIVO" | "NEGATIVO">("POSITIVO");
  const [cantidad, setCantidad] = useState("");
  const [udmId, setUdmId] = useState("");
  const [motivo, setMotivo] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api<Bodega[]>("/inventario/bodegas").then((b) => { setBodegas(b); setBodegaId(b[0]?.id ?? ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!q.trim() || prod) return;
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, prod, api]);

  function pick(p: Producto) {
    setProd(p);
    setResults([]);
    setQ(p.nombre);
    setUdmId(p.udms?.find((u) => u.esBase)?.udm?.id ?? "");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!prod || !bodegaId || !udmId || !cantidad) { setMsg({ ok: false, text: "Completa producto, bodega, cantidad y UDM." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/inventario/ajustes", {
        method: "POST",
        body: JSON.stringify({ productoId: prod.id, bodegaId, udmId, cantidad: Number(cantidad), signo, motivo: motivo || "Ajuste manual" }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `Ajuste ${signo === "POSITIVO" ? "+" : "−"}${cantidad} aplicado a ${prod.nombre}. Movimiento registrado en el kardex.` });
      setCantidad(""); setMotivo("");
    } catch (e) {
      setMsg({ ok: false, text: `No se pudo aplicar: ${(e as Error).message}` });
    } finally { setBusy(false); }
  }

  const inp = "w-full rounded-lg border border-border-default bg-canvas px-3 py-2.5 text-[14px] text-text-primary outline-none focus:border-border-focus";
  const lbl = "mb-1.5 block text-[13px] font-semibold text-text-secondary";

  return (
    <>
      <PageHead pathname={pathname} actions={<span className="rounded-full bg-success-soft px-2.5 py-1 text-[12px] font-semibold text-success-text">Escribe en el kardex</span>} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.2fr_1fr]">
        <Card title="Nuevo ajuste de inventario" icon="sliders-horizontal">
          <form onSubmit={submit} className="flex flex-col gap-4 p-2">
            <div className="relative">
              <label className={lbl}>Producto</label>
              <input className={inp} value={q} onChange={(e) => { setQ(e.target.value); setProd(null); }} placeholder="Busca por nombre o SKU…" />
              {results.length > 0 && !prod && (
                <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                  {results.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => pick(p)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                        <Icon name="package" size={14} className="text-brand" />
                        <span className="font-medium text-text-primary">{p.nombre}</span>
                        <span className="ml-auto text-[12px] text-text-tertiary">{p.sku}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <CampoBodega bodegas={bodegas} value={bodegaId} onChange={setBodegaId} />
              <div>
                <label className={lbl}>UDM</label>
                <select className={inp} value={udmId} onChange={(e) => setUdmId(e.target.value)}>
                  {(prod?.udms ?? []).map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}{u.esBase ? " (base)" : ""}</option>)}
                  {!prod && <option value="">Elige un producto</option>}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={lbl}>Signo</label>
                <div className="flex gap-2">
                  {(["POSITIVO", "NEGATIVO"] as const).map((s) => (
                    <button key={s} type="button" onClick={() => setSigno(s)} className={`flex flex-1 items-center justify-center gap-1 rounded-lg border px-3 py-2.5 text-[14px] font-semibold transition-colors ${signo === s ? (s === "POSITIVO" ? "border-success-text bg-success-soft text-success-text" : "border-error-text bg-error-soft text-error-text") : "border-border-default text-text-secondary hover:bg-surface-2"}`}>
                      <Icon name={s === "POSITIVO" ? "arrow-up" : "arrow-down"} size={14} /> {s === "POSITIVO" ? "Entrada" : "Salida"}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className={lbl}>Cantidad</label>
                <input className={inp} type="number" min="0" step="any" value={cantidad} onChange={(e) => setCantidad(e.target.value)} placeholder="0" />
              </div>
            </div>
            <div>
              <label className={lbl}>Motivo</label>
              <input className={inp} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Conteo físico, avería, sobrante…" />
            </div>
            {msg && (
              <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                <Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}
              </div>
            )}
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Aplicar ajuste
            </button>
          </form>
        </Card>
        <Card title="Cómo funciona" icon="shield-check">
          <div className="flex flex-col gap-3 p-3 text-[14px] text-text-secondary">
            <p>El ajuste <strong className="text-text-primary">no edita un saldo a mano</strong>: registra un movimiento en el kardex (append-only) y el saldo se recalcula con costo promedio ponderado.</p>
            <p>La cantidad se convierte a la <strong className="text-text-primary">UDM base</strong> del producto según el factor configurado (ej. 1 caja = 12 unidades).</p>
            <p>Tras aplicar, míralo reflejado en <strong className="text-text-primary">Existencias y kardex</strong>.</p>
          </div>
        </Card>
      </div>
    </>
  );
}

/* ───────────────────────── Inventario · Alertas de reorden ───────────────────────── */

function AlertasView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [data, setData] = useState<Alerta[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { void api<Alerta[]>("/inventario/alertas/reorden").then(setData).catch(() => setErr(true)); }, [api]);

  return (
    <>
      <PageHead pathname={pathname} actions={data ? <span className="rounded-full bg-warning-soft px-2.5 py-1 text-[12px] font-semibold text-warning-text">{num(data.length)} por reordenar</span> : undefined} />
      {err && <ErrorBox />}
      <Card title="Productos en o bajo el stock mínimo" icon="gauge">
        {!data ? <Loading /> : (
          <Table
            cols={[{ key: "nombre", label: "Producto" }, { key: "cat", label: "Categoría" }, { key: "stock", label: "Stock total", align: "right" }, { key: "min", label: "Mínimo", align: "right" }, { key: "falta", label: "Sugerido a comprar", align: "right" }, { key: "estado", label: "Estado", badge: true }]}
            rows={data.map((a) => ({
              nombre: <span className="font-semibold text-text-primary">{a.nombre}</span>,
              cat: a.categoria ?? "—",
              stock: `${num(a.stockTotal)} ${a.udmBase ?? ""}`,
              min: num(a.stockMinimo),
              falta: num(Math.max(a.faltante, a.stockMinimo - a.stockTotal)),
              estado: a.stockTotal === 0 ? "Agotado" : "Bajo",
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Inventario · Traslados / Lotes (muestra) ───────────────────────── */

type TrasladoLineaReq = { producto: Producto; udmId: string; cantidad: string };
type TrasladoRow = {
  id: string; numero: string; estado: string; nota: string | null; creadoEn: string;
  bodegaOrigen: { codigo: string; nombre: string }; bodegaDestino: { codigo: string; nombre: string };
  lineas: Array<{ id: string; cantidadEnviada: string | number; producto: { nombre: string } }>;
};

function TrasladosView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [traslados, setTraslados] = useState<TrasladoRow[] | null>(null);
  const [bodegas, setBodegas] = useState<Bodega[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);

  // Estado del formulario
  const [origenId, setOrigenId] = useState("");
  const [destinoId, setDestinoId] = useState("");
  const [nota, setNota] = useState("");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [lineas, setLineas] = useState<TrasladoLineaReq[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<TrasladoRow[]>("/inventario/traslados").then(setTraslados).catch(() => setTraslados([]));
  }, [api, reload]);
  useEffect(() => {
    void api<Bodega[]>("/inventario/bodegas").then((b) => { setBodegas(b); setOrigenId(b[0]?.id ?? ""); setDestinoId(b[1]?.id ?? b[0]?.id ?? ""); }).catch(() => {});
  }, [api]);
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, api]);

  function addLinea(p: Producto) {
    if (lineas.some((l) => l.producto.id === p.id)) { setQ(""); setResults([]); return; }
    setLineas((s) => [...s, { producto: p, udmId: p.udms?.find((u) => u.esBase)?.udm?.id ?? "", cantidad: "1" }]);
    setQ(""); setResults([]);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!origenId || !destinoId) { setMsg({ ok: false, text: "Elige bodega de origen y destino." }); return; }
    if (origenId === destinoId) { setMsg({ ok: false, text: "Origen y destino deben ser distintos." }); return; }
    if (lineas.length === 0) { setMsg({ ok: false, text: "Agrega al menos un producto." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/inventario/traslados", {
        method: "POST",
        body: JSON.stringify({
          bodegaOrigenId: origenId, bodegaDestinoId: destinoId, nota: nota || undefined,
          lineas: lineas.map((l) => ({ productoId: l.producto.id, udmId: l.udmId, cantidad: Number(l.cantidad) || 0 })),
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      const t = await res.json();
      setMsg({ ok: true, text: `Traslado ${t.numero} registrado. Stock movido y kardex actualizado.` });
      setLineas([]); setNota("");
      setReload((n) => n + 1);
      setTimeout(() => { setOpen(false); setMsg(null); }, 900);
    } catch (e) {
      setMsg({ ok: false, text: `No se pudo trasladar: ${(e as Error).message}` });
    } finally { setBusy(false); }
  }

  return (
    <>
      {/*
        Un traslado mueve stock ENTRE bodegas: con una sola no hay a dónde
        moverlo. En vez de ofrecer un formulario que siempre falla con «origen y
        destino deben ser distintos», se explica y se deja el histórico visible.
      */}
      <PageHead pathname={pathname} actions={bodegas.length >= 2 ? (
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nuevo traslado"}
        </button>
      ) : undefined} />
      {bodegas.length === 1 && (
        <div className="mb-3 flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2.5 text-[13px] text-info-text">
          <Icon name="info" size={15} className="mt-0.5 shrink-0" />
          Solo hay una bodega ({bodegas[0].nombre}), así que no hay traslados que hacer. Esta pantalla se activa sola al crear una segunda bodega en Inventario › Bodegas.
        </div>
      )}
      {open && bodegas.length >= 2 && (
        <SheetCard onClose={() => setOpen(false)} title="Nuevo traslado entre bodegas" icon="arrow-left-right">
          <form onSubmit={submit} className="flex flex-col gap-4 p-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL}>Bodega origen</label>
                <select className={FIELD} value={origenId} onChange={(e) => setOrigenId(e.target.value)}>
                  {bodegas.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}
                </select>
              </div>
              <div>
                <label className={LABEL}>Bodega destino</label>
                <select className={FIELD} value={destinoId} onChange={(e) => setDestinoId(e.target.value)}>
                  {bodegas.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}
                </select>
              </div>
            </div>
            <div className="relative">
              <label className={LABEL}>Agregar producto</label>
              <input className={FIELD} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre o SKU…" />
              {results.length > 0 && (
                <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                  {results.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => addLinea(p)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                        <Icon name="package" size={14} className="text-brand" />
                        <span className="font-medium text-text-primary">{p.nombre}</span>
                        <span className="ml-auto text-[12px] text-text-tertiary">{p.sku}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {lineas.length > 0 && (
              <div className="flex flex-col gap-2">
                {lineas.map((l, i) => (
                  <div key={l.producto.id} className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                    <Icon name="package" size={14} className="text-brand" />
                    <span className="flex-1 truncate text-[14px] font-medium text-text-primary">{l.producto.nombre}</span>
                    <input type="number" min="0" step="any" value={l.cantidad} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, cantidad: e.target.value } : x))} className="w-24 rounded-lg border border-border-default bg-surface px-2 py-1.5 text-right text-[14px] outline-none focus:border-border-focus" />
                    <select value={l.udmId} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, udmId: e.target.value } : x))} className="rounded-lg border border-border-default bg-surface px-2 py-1.5 text-[13px] outline-none focus:border-border-focus">
                      {(l.producto.udms ?? []).map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}{u.esBase ? " (base)" : ""}</option>)}
                    </select>
                    <button type="button" onClick={() => setLineas((s) => s.filter((_, j) => j !== i))} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                  </div>
                ))}
              </div>
            )}
            <div>
              <label className={LABEL}>Nota</label>
              <input className={FIELD} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Surtido, reabastecimiento…" />
            </div>
            {msg && (
              <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                <Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}
              </div>
            )}
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="arrow-left-right" size={15} />} Registrar traslado
            </button>
          </form>
        </SheetCard>
      )}
      <Card title="Traslados entre bodegas" icon="arrow-left-right">
        {!traslados ? <Loading /> : traslados.length === 0 ? <Empty text="Aún no hay traslados. Crea el primero con «Nuevo traslado»." /> : (
          <Table
            cols={[{ key: "num", label: "N°" }, { key: "origen", label: "Origen" }, { key: "destino", label: "Destino" }, { key: "items", label: "Ítems", align: "right" }, { key: "fecha", label: "Fecha" }, { key: "estado", label: "Estado", badge: true }]}
            rows={traslados.map((t) => ({
              num: <span className="font-semibold text-text-primary">{t.numero}</span>,
              origen: t.bodegaOrigen.nombre,
              destino: t.bodegaDestino.nombre,
              items: num(t.lineas.length),
              fecha: new Date(t.creadoEn).toLocaleDateString("es-CO"),
              estado: t.estado === "RECIBIDO" ? "Recibido" : t.estado,
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Inventario · Lotes y series ───────────────────────── */

type LoteRow = {
  id: string; codigo: string;
  producto: { id: string; sku: string; nombre: string };
  fechaVencimiento: string | null;
  diasParaVencer: number | null;
  estadoVencimiento: "sin_fecha" | "vencido" | "por_vencer" | "vigente";
  saldoTotal: number;
  porBodega: Array<{ bodegaId: string; bodega: string; codigoBodega: string; cantidad: number }>;
};
type SerieRow = { id: string; numeroSerie: string; estado: string; producto: { id: string; sku: string; nombre: string }; creadoEn: string };
type SerieDetalle = SerieRow & {
  venta: { facturaId: string; fecha: string; numeroFiscal: string | null; cliente: string; documento: string | null; telefono: string | null } | null;
  garantias: Array<{ id: string; estado: string; descripcion: string | null; creadoEn: string }>;
  movimientos: Array<{ id: string; fecha: string; tipo: string; bodega: string; cantidad: number; nota: string | null }>;
};

const etiquetaVencimiento: Record<LoteRow["estadoVencimiento"], string> = {
  sin_fecha: "Sin vencimiento",
  vencido: "Vencido",
  por_vencer: "Por vencer",
  vigente: "Vigente",
};

function LotesView({ pathname }: { pathname: string }) {
  const [tab, setTab] = useState<"lotes" | "series">("lotes");
  return (
    <>
      <PageHead pathname={pathname} />
      <div className="mb-4 flex gap-1 rounded-lg border border-border-subtle bg-surface p-1">
        {([["lotes", "Lotes y vencimientos", "layers"], ["series", "Números de serie", "shield-check"]] as const).map(([k, label, icon]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-2 text-[13px] font-semibold ${tab === k ? "bg-brand text-white" : "text-text-secondary hover:bg-surface-2"}`}>
            <Icon name={icon} size={14} /> {label}
          </button>
        ))}
      </div>
      {tab === "lotes" ? <LotesPanel /> : <SeriesPanel />}
    </>
  );
}

function LotesPanel() {
  const api = useApi();
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const [q, setQ] = useState("");
  const { data: lotes } = useFetch<LoteRow[]>(`/inventario/lotes${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`, reload);
  const { data: alertas } = useFetch<{ dias: number; vencidos: LoteRow[]; porVencer: LoteRow[] }>("/inventario/lotes/alertas?dias=30", reload);

  const [open, setOpen] = useState(false);
  const [busca, setBusca] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [prod, setProd] = useState<Producto | null>(null);
  const [codigo, setCodigo] = useState("");
  const [vence, setVence] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [entrada, setEntrada] = useState<LoteRow | null>(null);

  useEffect(() => {
    if (!busca.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(busca)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [busca, api]);

  async function crear() {
    if (!prod || !codigo.trim()) { setMsg({ ok: false, text: "Elige el producto y escribe el código del lote." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/inventario/lotes", {
        method: "POST",
        body: JSON.stringify({ productoId: prod.id, codigo: codigo.trim(), fechaVencimiento: vence ? new Date(vence).toISOString() : undefined }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `Lote ${codigo.trim()} creado. Ahora regístrale la entrada de stock.` });
      setCodigo(""); setVence(""); setProd(null); setBusca(""); setReload((n) => n + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo crear: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  const criticos = [...(alertas?.vencidos ?? []), ...(alertas?.porVencer ?? [])];

  return (
    <>
      {criticos.length > 0 && (
        <div className="mb-4 rounded-xl border border-warning-border bg-warning-soft p-4">
          <div className="mb-2 flex items-center gap-2 text-[14px] font-bold text-warning-text">
            <Icon name="alert-triangle" size={16} />
            {alertas!.vencidos.length > 0
              ? `${alertas!.vencidos.length} lote(s) vencido(s) todavía con existencias`
              : `${alertas!.porVencer.length} lote(s) por vencer en los próximos 30 días`}
          </div>
          <div className="flex flex-wrap gap-2">
            {criticos.slice(0, 8).map((l) => (
              <span key={l.id} className="rounded-md bg-surface px-2 py-1 text-[12px] text-text-secondary">
                <b>{l.producto.nombre}</b> · lote {l.codigo} · {l.saldoTotal} und ·{" "}
                {l.diasParaVencer !== null && l.diasParaVencer < 0 ? `vencido hace ${-l.diasParaVencer} d` : `vence en ${l.diasParaVencer} d`}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="mb-4 flex items-center gap-2">
        <div className="relative flex-1">
          <Icon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
          <input className={`${FIELD} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por lote, producto o SKU…" />
        </div>
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nuevo lote"}
        </button>
      </div>

      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Crear lote" icon="layers">
          <div className="flex flex-col gap-3 p-2">
            <p className="text-[13px] text-text-secondary">
              El lote agrupa unidades que comparten origen y vencimiento. El producto debe tener activada
              la opción <b>&ldquo;maneja lote&rdquo;</b> en su editor; si no, el sistema lo rechaza.
            </p>
            <div className="relative">
              <label className={LABEL}>Producto *</label>
              {prod ? (
                <div className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <Icon name="package" size={14} className="text-brand" />
                  <span className="flex-1 truncate text-[14px]">{prod.nombre}</span>
                  <span className="text-[12px] text-text-tertiary">{prod.sku}</span>
                  <button onClick={() => setProd(null)} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                </div>
              ) : (
                <>
                  <input className={FIELD} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Busca por nombre o SKU…" />
                  {results.length > 0 && (
                    <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                      {results.map((p) => (
                        <li key={p.id}>
                          <button type="button" onClick={() => { setProd(p); setResults([]); setBusca(""); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                            <Icon name="package" size={14} className="text-brand" /><span className="flex-1 truncate">{p.nombre}</span><span className="text-[12px] text-text-tertiary">{p.sku}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div><label className={LABEL}>Código del lote *</label><input className={FIELD} value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="Ej: L-2026-04" /></div>
              <div><label className={LABEL}>Vence (opcional)</label><input type="date" className={FIELD} value={vence} onChange={(e) => setVence(e.target.value)} /></div>
            </div>
            {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
            <button onClick={() => void crear()} disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="plus" size={15} />} Crear lote
            </button>
          </div>
        </SheetCard>
      )}

      <Card title={`Lotes${lotes ? ` (${lotes.length})` : ""}`} icon="layers">
        {!lotes ? <div className="p-6 text-center text-[14px] text-text-tertiary">Cargando…</div>
          : lotes.length === 0 ? (
            <div className="p-6 text-center text-[14px] text-text-tertiary">
              Todavía no hay lotes. Actívale &ldquo;maneja lote&rdquo; a un producto y créale el primero.
            </div>
          ) : (
            <Table
              cols={[
                { key: "prod", label: "Producto" }, { key: "lote", label: "Lote" },
                { key: "cant", label: "Existencias", align: "right" }, { key: "bod", label: "Bodegas" },
                { key: "vence", label: "Vence" }, { key: "estado", label: "Estado", badge: true },
                { key: "acc", label: "" },
              ]}
              rows={lotes.map((l) => ({
                prod: <span title={l.producto.sku}>{l.producto.nombre}</span>,
                lote: <span className="font-mono text-[13px]">{l.codigo}</span>,
                cant: num(l.saldoTotal),
                bod: l.porBodega.length ? l.porBodega.map((b) => `${b.codigoBodega} ${num(b.cantidad)}`).join(" · ") : "—",
                vence: l.fechaVencimiento ? new Date(l.fechaVencimiento).toLocaleDateString("es-CO") : "—",
                estado: etiquetaVencimiento[l.estadoVencimiento],
                acc: (
                  <button onClick={() => setEntrada(l)} className="rounded-md border border-border-default px-2 py-1 text-[12px] font-semibold text-text-secondary hover:bg-surface-2">
                    Entrada
                  </button>
                ),
              }))}
            />
          )}
      </Card>

      {entrada && <EntradaLoteModal lote={entrada} onClose={() => setEntrada(null)} onHecho={() => { setEntrada(null); setReload((n) => n + 1); }} />}
    </>
  );
}

function EntradaLoteModal({ lote, onClose, onHecho }: { lote: LoteRow; onClose: () => void; onHecho: () => void }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [bodegas, setBodegas] = useState<{ id: string; nombre: string; codigo: string }[]>([]);
  const [udms, setUdms] = useState<Array<{ udm: { id: string; codigo: string }; esBase: boolean }>>([]);
  const [f, setF] = useState({ bodegaId: "", udmId: "", cantidad: "", costoUnitario: "", motivo: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([
      api<{ id: string; nombre: string; codigo: string }[]>("/inventario/bodegas"),
      api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(lote.producto.sku)}&limit=5`),
    ]).then(([b, ps]) => {
      setBodegas(b);
      const p = ps.find((x) => x.id === lote.producto.id);
      const us = (p?.udms ?? []) as Array<{ udm: { id: string; codigo: string }; esBase: boolean }>;
      setUdms(us);
      setF((s) => ({ ...s, bodegaId: b[0]?.id ?? "", udmId: us.find((u) => u.esBase)?.udm.id ?? us[0]?.udm.id ?? "" }));
    }).catch(() => {});
  }, [api, lote]);

  async function enviar() {
    if (!f.bodegaId || !f.udmId || !Number(f.cantidad)) { setMsg("Bodega, unidad y cantidad son obligatorias."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/lotes/${lote.id}/entradas`, {
        method: "POST",
        body: JSON.stringify({
          bodegaId: f.bodegaId, udmId: f.udmId, cantidad: Number(f.cantidad),
          costoUnitario: f.costoUnitario ? Number(f.costoUnitario) : undefined,
          motivo: f.motivo.trim() || undefined,
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      onHecho();
    } catch (e) { setMsg(`No se pudo: ${(e as Error).message}`); }
    finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-lg overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="package-plus" size={16} className="text-brand" /> Entrada al lote {lote.codigo}
          </h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>
        <div className="space-y-3 p-4">
          <p className="text-[13px] text-text-secondary">{lote.producto.nombre} · existencias actuales: <b>{num(lote.saldoTotal)}</b></p>
          <div className="grid grid-cols-2 gap-3">
            <CampoBodega label="Bodega *" bodegas={bodegas} value={f.bodegaId} onChange={(id) => setF((s) => ({ ...s, bodegaId: id }))} />
            <div><label className={LABEL}>Unidad *</label><select className={FIELD} value={f.udmId} onChange={(e) => setF((s) => ({ ...s, udmId: e.target.value }))}>{udms.map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}</option>)}</select></div>
            <div><label className={LABEL}>Cantidad *</label><input type="number" min="0" step="any" className={FIELD} value={f.cantidad} onChange={(e) => setF((s) => ({ ...s, cantidad: e.target.value }))} /></div>
            <div><label className={LABEL}>Costo unitario</label><input type="number" min="0" step="any" className={FIELD} value={f.costoUnitario} onChange={(e) => setF((s) => ({ ...s, costoUnitario: e.target.value }))} placeholder="Recalcula el promedio" /></div>
          </div>
          <div><label className={LABEL}>Motivo</label><input className={FIELD} value={f.motivo} onChange={(e) => setF((s) => ({ ...s, motivo: e.target.value }))} placeholder="Opcional" /></div>
          {msg && <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text"><Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {msg}</div>}
        </div>
        <div className="flex justify-end gap-2 border-t border-border-subtle px-4 py-3">
          <button onClick={onClose} className="rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
          <button onClick={() => void enviar()} disabled={busy} className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
            {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="package-plus" size={15} />} Registrar entrada
          </button>
        </div>
      </div>
    </div>
  );
}

function SeriesPanel() {
  const api = useApi();
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const [q, setQ] = useState("");
  const [estado, setEstado] = useState("");
  const { data: series } = useFetch<SerieRow[]>(
    `/inventario/series?${new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(estado ? { estado } : {}) })}`,
    reload,
  );
  const [open, setOpen] = useState(false);
  const [detalle, setDetalle] = useState<SerieDetalle | null>(null);

  const [busca, setBusca] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [prod, setProd] = useState<Producto | null>(null);
  const [bodegas, setBodegas] = useState<{ id: string; nombre: string; codigo: string }[]>([]);
  const [bodegaId, setBodegaId] = useState("");
  const [numeros, setNumeros] = useState("");
  const [costo, setCosto] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api<{ id: string; nombre: string; codigo: string }[]>("/inventario/bodegas").then((b) => { setBodegas(b); setBodegaId((v) => v || b[0]?.id || ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!busca.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(busca)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [busca, api]);

  const lista = numeros.split(/[\n,;]+/).map((n) => n.trim()).filter(Boolean);

  async function registrar() {
    if (!prod || !bodegaId || lista.length === 0) { setMsg({ ok: false, text: "Elige producto, bodega y escribe al menos un número de serie." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/inventario/series", {
        method: "POST",
        body: JSON.stringify({ productoId: prod.id, bodegaId, numeros: lista, costoUnitario: costo ? Number(costo) : undefined }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      const r = await res.json();
      setMsg({ ok: true, text: `${r.cantidad} serie(s) registradas; entraron al stock de la bodega.` });
      setNumeros(""); setProd(null); setReload((n) => n + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  async function abrirDetalle(id: string) {
    try { setDetalle(await api<SerieDetalle>(`/inventario/series/${id}`)); } catch { /* la fila sigue ahí */ }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Icon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
          <input className={`${FIELD} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por número de serie, producto o SKU…" />
        </div>
        <select className={`${FIELD} w-auto`} value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {["DISPONIBLE", "VENDIDA", "EN_GARANTIA", "EN_RMA", "DADA_DE_BAJA"].map((e) => <option key={e} value={e}>{e.replace(/_/g, " ")}</option>)}
        </select>
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Registrar series"}
        </button>
      </div>

      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Registrar números de serie" icon="shield-check">
          <div className="flex flex-col gap-3 p-2">
            <p className="text-[13px] text-text-secondary">
              Cada serie es <b>una unidad física</b>, así que al registrarlas entran al stock de la bodega
              (una unidad por serie). El producto debe tener activado <b>&ldquo;maneja serie&rdquo;</b>.
            </p>
            <div className="relative">
              <label className={LABEL}>Producto *</label>
              {prod ? (
                <div className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <Icon name="package" size={14} className="text-brand" />
                  <span className="flex-1 truncate text-[14px]">{prod.nombre}</span>
                  <button onClick={() => setProd(null)} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                </div>
              ) : (
                <>
                  <input className={FIELD} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Busca por nombre o SKU…" />
                  {results.length > 0 && (
                    <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                      {results.map((p) => (
                        <li key={p.id}>
                          <button type="button" onClick={() => { setProd(p); setResults([]); setBusca(""); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                            <Icon name="package" size={14} className="text-brand" /><span className="flex-1 truncate">{p.nombre}</span><span className="text-[12px] text-text-tertiary">{p.sku}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <CampoBodega label="Bodega *" bodegas={bodegas} value={bodegaId} onChange={setBodegaId} etiqueta={(b) => `${b.nombre} (${b.codigo})`} />
              <div><label className={LABEL}>Costo unitario</label><input type="number" min="0" step="any" className={FIELD} value={costo} onChange={(e) => setCosto(e.target.value)} placeholder="Recalcula el promedio" /></div>
            </div>
            <div>
              <label className={LABEL}>Números de serie * <span className="font-normal text-text-tertiary">(uno por línea, o separados por coma)</span></label>
              <textarea className={`${FIELD} min-h-[92px] font-mono`} value={numeros} onChange={(e) => setNumeros(e.target.value)} placeholder={"TP-9001\nTP-9002\nTP-9003"} />
              {lista.length > 0 && <p className="mt-1 text-[12px] text-text-tertiary">{lista.length} serie(s) · entrarán {lista.length} unidad(es) al stock</p>}
            </div>
            {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
            <button onClick={() => void registrar()} disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="shield-check" size={15} />} Registrar series
            </button>
          </div>
        </SheetCard>
      )}

      <Card title={`Series${series ? ` (${series.length})` : ""}`} icon="shield-check">
        {!series ? <div className="p-6 text-center text-[14px] text-text-tertiary">Cargando…</div>
          : series.length === 0 ? (
            <div className="p-6 text-center text-[14px] text-text-tertiary">
              No hay series registradas con ese filtro.
            </div>
          ) : (
            <>
              <p className="px-1 pb-2 text-[12px] text-text-tertiary">Clic en una fila para ver dónde está, a quién se le vendió y sus garantías.</p>
              <Table
                cols={[{ key: "serie", label: "N° de serie" }, { key: "prod", label: "Producto" }, { key: "estado", label: "Estado", badge: true }, { key: "alta", label: "Registrada" }]}
                rows={series.map((s) => ({
                  serie: <span className="font-mono text-[13px] font-semibold">{s.numeroSerie}</span>,
                  prod: s.producto.nombre,
                  estado: s.estado.replace(/_/g, " "),
                  alta: new Date(s.creadoEn).toLocaleDateString("es-CO"),
                }))}
                onRow={(_r, i) => void abrirDetalle(series[i]!.id)}
              />
            </>
          )}
      </Card>

      {detalle && <SerieDetalleModal serie={detalle} onClose={() => setDetalle(null)} onCambio={() => { setDetalle(null); setReload((n) => n + 1); }} />}
    </>
  );
}

function SerieDetalleModal({ serie, onClose, onCambio }: { serie: SerieDetalle; onClose: () => void; onCambio: () => void }) {
  const { authFetch } = useAuth();
  const [motivo, setMotivo] = useState("");
  const [bajaAbierta, setBajaAbierta] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function darBaja() {
    if (!motivo.trim()) { setMsg("Escribe el motivo de la baja."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/inventario/series/${serie.id}/baja`, { method: "POST", body: JSON.stringify({ motivo: motivo.trim() }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      onCambio();
    } catch (e) { setMsg(`No se pudo: ${(e as Error).message}`); }
    finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="shield-check" size={16} className="text-brand" />
            <span className="font-mono">{serie.numeroSerie}</span>
            <span className="rounded-md bg-surface-2 px-2 py-0.5 text-[12px] font-semibold text-text-secondary">{serie.estado.replace(/_/g, " ")}</span>
          </h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <div className="space-y-4 p-4">
          <div className="rounded-lg border border-border-subtle bg-canvas p-3">
            <p className="text-[14px] font-semibold text-text-primary">{serie.producto.nombre}</p>
            <p className="text-[12px] text-text-tertiary">SKU {serie.producto.sku} · registrada el {new Date(serie.creadoEn).toLocaleDateString("es-CO")}</p>
          </div>

          <div>
            <h4 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-text-tertiary">Venta</h4>
            {serie.venta ? (
              <div className="rounded-lg border border-border-subtle bg-canvas p-3 text-[14px]">
                <p><b>{serie.venta.cliente}</b>{serie.venta.documento ? ` · ${serie.venta.documento}` : ""}</p>
                <p className="text-[13px] text-text-secondary">
                  Factura {serie.venta.numeroFiscal ?? "—"} · {new Date(serie.venta.fecha).toLocaleDateString("es-CO")}
                  {serie.venta.telefono ? ` · tel ${serie.venta.telefono}` : ""}
                </p>
              </div>
            ) : <p className="text-[13px] text-text-tertiary">Todavía en inventario, no se ha vendido.</p>}
          </div>

          <div>
            <h4 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-text-tertiary">Garantías / RMA</h4>
            {serie.garantias.length ? (
              <ul className="space-y-1">
                {serie.garantias.map((g) => (
                  <li key={g.id} className="rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-[13px]">
                    <b>{g.estado}</b> · {g.descripcion ?? "sin descripción"} · {new Date(g.creadoEn).toLocaleDateString("es-CO")}
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-text-tertiary">Sin garantías registradas.</p>}
          </div>

          <div>
            <h4 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-text-tertiary">Recorrido</h4>
            <Table
              cols={[{ key: "fecha", label: "Fecha" }, { key: "tipo", label: "Movimiento", badge: true }, { key: "bod", label: "Bodega" }, { key: "cant", label: "Cant.", align: "right" }, { key: "nota", label: "Nota" }]}
              rows={serie.movimientos.map((m) => ({
                fecha: new Date(m.fecha).toLocaleString("es-CO"),
                tipo: m.tipo.replace(/_/g, " "),
                bod: m.bodega,
                cant: num(m.cantidad),
                nota: m.nota ?? "—",
              }))}
            />
          </div>

          {serie.estado === "DISPONIBLE" && (
            bajaAbierta ? (
              <div className="space-y-2 rounded-lg border border-error-border bg-error-soft p-3">
                <label className={LABEL}>Motivo de la baja</label>
                <input className={FIELD} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej: dañada en bodega" autoFocus />
                {msg && <p className="text-[13px] text-error-text">{msg}</p>}
                <div className="flex gap-2">
                  <button onClick={() => setBajaAbierta(false)} className="rounded-lg border border-border-default bg-surface px-3 py-2 text-[13px] font-semibold text-text-secondary">Cancelar</button>
                  <button onClick={() => void darBaja()} disabled={busy} className="flex items-center gap-2 rounded-lg bg-error-text px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-60">
                    {busy ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="package-x" size={14} />} Confirmar baja
                  </button>
                </div>
              </div>
            ) : (
              <button onClick={() => setBajaAbierta(true)} className="flex items-center gap-1.5 rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-error-text hover:bg-error-soft">
                <Icon name="package-x" size={14} /> Dar de baja esta unidad
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Conciliación bancaria ───────────────────────── */

type MovBanco = {
  id: string; fecha: string; descripcion: string; monto: number;
  referencia: string | null; conciliado: boolean;
  cruzadoCon: { id: string; tipo: string; descripcion: string; monto: number; tercero: string | null } | null;
};
type MovInterno = { id: string; tipo: string; fecha: string; descripcion: string; monto: number; metodo: string; referencia: string | null; tercero: string | null };
type Sugerencia = {
  movimientoBancarioId: string;
  banco: { fecha: string; descripcion: string; monto: number; referencia: string | null };
  interno: MovInterno;
  confianza: "alta" | "media";
  motivo: string;
};
type ResumenConc = {
  totalBanco: number; totalLibros: number; diferencia: number;
  movimientosBanco: number; bancoConciliados: number; bancoSinConciliar: number; montoBancoSinConciliar: number;
  movimientosLibros: number; librosSinConciliar: number; montoLibrosSinConciliar: number;
};

/**
 * Parser del extracto pegado. Acepta lo que sale de exportar a CSV desde el
 * banco: separador coma, punto y coma o tabulador, y montos con puntos de mil
 * y coma decimal (formato colombiano). Los paréntesis marcan negativo, que es
 * como algunos bancos imprimen los débitos.
 */
function parsearExtracto(texto: string): { filas: Array<{ fecha: string; descripcion: string; monto: number; referencia?: string }>; errores: string[] } {
  const filas: Array<{ fecha: string; descripcion: string; monto: number; referencia?: string }> = [];
  const errores: string[] = [];

  for (const [i, cruda] of texto.split("\n").entries()) {
    const linea = cruda.trim();
    if (!linea) continue;
    const partes = linea.split(/[;\t]|,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((p) => p.trim().replace(/^"|"$/g, ""));
    if (partes.length < 3) { errores.push(`Línea ${i + 1}: se esperaban al menos fecha, descripción y monto`); continue; }

    const [fechaCruda, descripcion, montoCrudo, referencia] = partes;
    // dd/mm/aaaa o aaaa-mm-dd
    let fecha = fechaCruda ?? "";
    const dmy = fecha.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (dmy) fecha = `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) { errores.push(`Línea ${i + 1}: fecha no reconocida ("${fechaCruda}")`); continue; }

    let bruto = (montoCrudo ?? "").replace(/[$\s]/g, "");
    const negativo = /^\(.*\)$/.test(bruto) || bruto.startsWith("-");
    bruto = bruto.replace(/[()-]/g, "");
    // 1.234.567,89 → 1234567.89   ·   1234567.89 se deja igual
    if (bruto.includes(",")) bruto = bruto.replace(/\./g, "").replace(",", ".");
    const monto = Number(bruto);
    if (!Number.isFinite(monto)) { errores.push(`Línea ${i + 1}: monto no reconocido ("${montoCrudo}")`); continue; }

    filas.push({
      fecha: new Date(`${fecha}T12:00:00`).toISOString(),
      descripcion: descripcion || "(sin descripción)",
      monto: negativo ? -Math.abs(monto) : monto,
      referencia: referencia || undefined,
    });
  }
  return { filas, errores };
}

const hoyISO = () => new Date().toISOString().slice(0, 10);
const haceDias = (d: number) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);

function ConciliacionView({ pathname }: { pathname: string }) {
  const { authFetch } = useAuth();
  const [desde, setDesde] = useState(haceDias(30));
  const [hasta, setHasta] = useState(hoyISO());
  const [reload, setReload] = useState(0);
  const rango = `desde=${desde}&hasta=${hasta}`;

  const { data: res } = useFetch<ResumenConc>(`/finanzas/resumen?${rango}`, reload);
  const { data: movs } = useFetch<MovBanco[]>(`/finanzas/movimientos?${rango}`, reload);
  const { data: pend } = useFetch<MovInterno[]>(`/finanzas/pendientes?${rango}`, reload);
  const { data: sug } = useFetch<Sugerencia[]>(`/finanzas/sugerencias?${rango}`, reload);

  const [cargar, setCargar] = useState(false);
  const [texto, setTexto] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [seleccion, setSeleccion] = useState<{ banco?: MovBanco; interno?: MovInterno }>({});

  const previa = parsearExtracto(texto);

  async function llamar(path: string, init: RequestInit) {
    setBusy(true); setMsg(null);
    try {
      const r = await authFetch(path, init);
      if (!r.ok) throw new Error((await r.text()).slice(0, 200));
      setReload((n) => n + 1);
      return await r.json();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return null; }
    finally { setBusy(false); }
  }

  async function subirExtracto() {
    if (!previa.filas.length) { setMsg({ ok: false, text: "No se reconoció ninguna línea válida." }); return; }
    const r = await llamar("/finanzas/movimientos", { method: "POST", body: JSON.stringify({ movimientos: previa.filas }) });
    if (r) {
      setMsg({ ok: true, text: `${r.cargados} movimiento(s) cargados${r.duplicadosIgnorados ? `; ${r.duplicadosIgnorados} ya estaban y se ignoraron` : ""}.` });
      setTexto("");
    }
  }

  async function auto() {
    const r = await llamar(`/finanzas/conciliar-automatico?${rango}`, { method: "POST" });
    if (r) setMsg({ ok: true, text: `${r.aplicadas} cruce(s) aplicados${r.revisarManualmente ? `; ${r.revisarManualmente} quedan para revisar a mano (varios candidatos con el mismo monto)` : ""}.` });
  }

  async function cruzarManual() {
    if (!seleccion.banco || !seleccion.interno) return;
    const r = await llamar(`/finanzas/movimientos/${seleccion.banco.id}/conciliar`, {
      method: "POST",
      body: JSON.stringify({ refTipo: seleccion.interno.tipo, refId: seleccion.interno.id }),
    });
    if (r) {
      setMsg({ ok: true, text: r.aviso ? `Cruzado, pero ojo: ${r.aviso} (diferencia ${money(r.diferencia)}).` : "Movimientos cruzados." });
      setSeleccion({});
    }
  }

  const bancoLibre = (movs ?? []).filter((m) => !m.conciliado);
  const conciliados = (movs ?? []).filter((m) => m.conciliado);

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setCargar((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={cargar ? "x" : "upload"} size={14} /> {cargar ? "Cerrar" : "Cargar extracto"}
        </button>
      } />

      <div className="mb-4"><RangoControl desde={desde} hasta={hasta} onChange={(d, h) => { setDesde(d); setHasta(h); }} /></div>

      {res && (
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <Stat icon="landmark" label="Según el banco" value={money(res.totalBanco)} />
          <Stat icon="receipt" label="Según el ERP" value={money(res.totalLibros)} tone="accent" />
          <Stat icon="arrow-left-right" label="Diferencia" value={money(res.diferencia)} tone={Math.abs(res.diferencia) < 0.01 ? "success" : "warning"} />
          <Stat icon="hourglass" label="Sin conciliar" value={`${res.bancoSinConciliar} banco · ${res.librosSinConciliar} ERP`} tone={res.bancoSinConciliar + res.librosSinConciliar === 0 ? "success" : "warning"} />
        </div>
      )}

      <div className="mb-4 rounded-lg border border-border-subtle bg-surface px-4 py-3 text-[13px] text-text-secondary">
        Aquí solo entra lo que pasa por el banco: transferencias, datáfono y cheques.
        El <b>efectivo no se concilia</b> — ese se controla en el arqueo del turno de caja.
      </div>

      {msg && <div className={`mb-4 flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}

      {cargar && (
        <Card title="Cargar el extracto del banco" icon="upload">
          <div className="flex flex-col gap-3 p-2">
            <p className="text-[13px] text-text-secondary">
              Pega las filas del extracto, una por línea: <b>fecha, descripción, monto, referencia</b> (la
              referencia es opcional). Sirve el CSV del banco tal cual — separador coma, punto y coma o
              tabulador; los montos aceptan <code>1.234.567,89</code> y los débitos en negativo o entre paréntesis.
              Volver a cargar el mismo archivo no duplica nada.
            </p>
            <textarea
              className={`${FIELD} min-h-[140px] font-mono text-[13px]`}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              placeholder={"03/08/2026;ABONO PSE CONSTRUCCIONES LLANO;1.250.000;TRF-99812\n03/08/2026;CUOTA DE MANEJO;(19.900)\n02/08/2026;PAGO DATAFONO LOTE 4471;348.900"}
            />
            {texto.trim() && (
              <div className="rounded-lg border border-border-subtle bg-canvas p-3 text-[13px]">
                <p className="font-semibold text-text-primary">{previa.filas.length} línea(s) reconocidas</p>
                {previa.errores.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-error-text">
                    {previa.errores.slice(0, 5).map((e) => <li key={e}>• {e}</li>)}
                  </ul>
                )}
                {previa.filas.slice(0, 3).map((f, i) => (
                  <p key={i} className="mt-1 text-text-secondary">{new Date(f.fecha).toLocaleDateString("es-CO")} · {f.descripcion} · <b>{money(f.monto)}</b>{f.referencia ? ` · ${f.referencia}` : ""}</p>
                ))}
              </div>
            )}
            <button onClick={() => void subirExtracto()} disabled={busy || !previa.filas.length} className="flex items-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="upload" size={15} />} Cargar {previa.filas.length || ""} movimiento(s)
            </button>
          </div>
        </Card>
      )}

      {sug && sug.length > 0 && (
        <Card title={`Cruces propuestos (${sug.length})`} icon="wand-sparkles" right={
          <button onClick={() => void auto()} disabled={busy} className="rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
            Aplicar los seguros
          </button>
        }>
          <p className="px-1 pb-2 text-[12px] text-text-tertiary">
            Solo se aplican solos los de confianza alta. Cuando hay varios movimientos por el mismo monto
            no se adivina: cruzar mal es peor que no cruzar.
          </p>
          <Table
            cols={[
              { key: "fecha", label: "Fecha banco" }, { key: "banco", label: "Extracto" },
              { key: "erp", label: "Documento del ERP" }, { key: "monto", label: "Monto", align: "right" },
              { key: "conf", label: "Confianza", badge: true }, { key: "acc", label: "" },
            ]}
            rows={sug.map((s) => ({
              fecha: new Date(s.banco.fecha).toLocaleDateString("es-CO"),
              banco: s.banco.descripcion,
              erp: <span title={s.motivo}>{s.interno.descripcion}</span>,
              monto: money(s.banco.monto),
              conf: s.confianza === "alta" ? "Alta" : "Revisar",
              acc: (
                <button
                  onClick={() => void llamar(`/finanzas/movimientos/${s.movimientoBancarioId}/conciliar`, { method: "POST", body: JSON.stringify({ refTipo: s.interno.tipo, refId: s.interno.id }) })}
                  className="rounded-md border border-border-default px-2 py-1 text-[12px] font-semibold text-text-secondary hover:bg-surface-2">
                  Cruzar
                </button>
              ),
            }))}
          />
        </Card>
      )}

      {/* Cruce manual: se elige uno de cada lado y se enlazan */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title={`Extracto sin conciliar (${bancoLibre.length})`} icon="landmark">
          {bancoLibre.length === 0 ? <div className="p-6 text-center text-[14px] text-text-tertiary">Todo el extracto está cruzado.</div> : (
            <Table
              cols={[{ key: "fecha", label: "Fecha" }, { key: "desc", label: "Movimiento" }, { key: "monto", label: "Monto", align: "right" }]}
              rows={bancoLibre.map((m) => ({
                fecha: new Date(m.fecha).toLocaleDateString("es-CO"),
                desc: <span title={m.referencia ?? ""}>{m.descripcion}</span>,
                monto: money(m.monto),
              }))}
              onRow={(_r, i) => setSeleccion((s) => ({ ...s, banco: bancoLibre[i] }))}
              activeRow={seleccion.banco ? bancoLibre.findIndex((m) => m.id === seleccion.banco!.id) : undefined}
            />
          )}
        </Card>

        <Card title={`Cobros y pagos del ERP sin aparecer en el banco (${pend?.length ?? 0})`} icon="receipt">
          {!pend ? <div className="p-6 text-center text-[14px] text-text-tertiary">Cargando…</div>
            : pend.length === 0 ? <div className="p-6 text-center text-[14px] text-text-tertiary">Nada pendiente: todo lo cobrado por banco ya apareció en el extracto.</div> : (
              <Table
                cols={[{ key: "fecha", label: "Fecha" }, { key: "desc", label: "Documento" }, { key: "medio", label: "Medio" }, { key: "monto", label: "Monto", align: "right" }]}
                rows={pend.map((p) => ({
                  fecha: new Date(p.fecha).toLocaleDateString("es-CO"),
                  desc: p.descripcion,
                  medio: p.metodo,
                  monto: money(p.monto),
                }))}
                onRow={(_r, i) => setSeleccion((s) => ({ ...s, interno: pend[i] }))}
                activeRow={seleccion.interno ? pend.findIndex((p) => p.id === seleccion.interno!.id) : undefined}
              />
            )}
        </Card>
      </div>

      {(seleccion.banco || seleccion.interno) && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-brand/40 bg-brand-soft p-4">
          <div className="min-w-[180px] flex-1 text-[13px]">
            <p className="font-semibold text-text-primary">Banco</p>
            <p className="text-text-secondary">{seleccion.banco ? `${seleccion.banco.descripcion} · ${money(seleccion.banco.monto)}` : "Elige una fila del extracto"}</p>
          </div>
          <Icon name="arrow-left-right" size={18} className="text-brand" />
          <div className="min-w-[180px] flex-1 text-[13px]">
            <p className="font-semibold text-text-primary">ERP</p>
            <p className="text-text-secondary">{seleccion.interno ? `${seleccion.interno.descripcion} · ${money(seleccion.interno.monto)}` : "Elige un documento del ERP"}</p>
          </div>
          {seleccion.banco && seleccion.interno && Math.abs(seleccion.banco.monto - seleccion.interno.monto) > 0.009 && (
            <span className="rounded-md bg-warning-soft px-2 py-1 text-[12px] font-semibold text-warning-text">
              Difieren en {money(seleccion.banco.monto - seleccion.interno.monto)}
            </span>
          )}
          <button onClick={() => setSeleccion({})} className="rounded-lg border border-border-default bg-surface px-3 py-2 text-[13px] font-semibold text-text-secondary">Limpiar</button>
          <button onClick={() => void cruzarManual()} disabled={busy || !seleccion.banco || !seleccion.interno}
            className="rounded-lg bg-brand px-4 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
            Cruzar estos dos
          </button>
        </div>
      )}

      <div className="mt-4">
        <Card title={`Conciliados (${conciliados.length})`} icon="check">
          {conciliados.length === 0 ? <div className="p-6 text-center text-[14px] text-text-tertiary">Todavía no hay cruces en este período.</div> : (
            <Table
              cols={[
                { key: "fecha", label: "Fecha" }, { key: "banco", label: "Extracto" },
                { key: "erp", label: "Documento del ERP" }, { key: "monto", label: "Monto", align: "right" }, { key: "acc", label: "" },
              ]}
              rows={conciliados.map((m) => ({
                fecha: new Date(m.fecha).toLocaleDateString("es-CO"),
                banco: m.descripcion,
                erp: m.cruzadoCon ? `${m.cruzadoCon.descripcion}${m.cruzadoCon.tercero ? ` · ${m.cruzadoCon.tercero}` : ""}` : "—",
                monto: money(m.monto),
                acc: (
                  <button onClick={() => void llamar(`/finanzas/movimientos/${m.id}/desconciliar`, { method: "POST" })}
                    className="rounded-md border border-border-default px-2 py-1 text-[12px] font-semibold text-text-secondary hover:bg-surface-2">
                    Deshacer
                  </button>
                ),
              }))}
            />
          )}
        </Card>
      </div>
    </>
  );
}

/* ───────────────────────── Servicios técnicos ───────────────────────── */

type OrdenServicioRow = {
  id: string; numero: string; estado: string;
  equipo: string | null; problemaReportado: string | null;
  cliente: { id: string; nombre: string; documento?: string | null; telefono?: string | null };
  tecnico: { id: string; nombre: string } | null;
  garantia: { id: string; estado: string } | null;
  creadoEn: string;
  totalMateriales: number; totalManoObra: number; total: number;
};
type OrdenServicioDetalle = OrdenServicioRow & {
  diagnostico: string | null;
  facturaId: string | null;
  /** La orden está terminada y todavía sin cobrar. */
  cobrable: boolean;
  siguientesEstados: string[];
  materiales: Array<{ id: string; producto: { id: string; sku: string; nombre: string }; cantidad: number; costoUnitario: number; subtotal: number }>;
  manoObra: Array<{ id: string; descripcion: string; horas: number; valorHora: number; subtotal: number }>;
  garantia: { id: string; estado: string; descripcion: string | null; serie: { id: string; numeroSerie: string; estado: string } | null } | null;
};

const ESTADOS_OS = ["RECIBIDA", "EN_DIAGNOSTICO", "EN_REPARACION", "ESPERA_REPUESTO", "TERMINADA", "ENTREGADA", "CERRADA", "ANULADA"];
const bonito = (e: string) => e.charAt(0) + e.slice(1).toLowerCase().replace(/_/g, " ");

function ServiciosView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const [estado, setEstado] = useState("");
  const [q, setQ] = useState("");
  const { data: ordenes } = useFetch<OrdenServicioRow[]>(
    `/servicios?${new URLSearchParams({ ...(estado ? { estado } : {}), ...(q.trim() ? { q: q.trim() } : {}) })}`,
    reload,
  );
  const [abierta, setAbierta] = useState<OrdenServicioDetalle | null>(null);
  const [open, setOpen] = useState(false);

  // Alta
  const [clienteQ, setClienteQ] = useState("");
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [empleados, setEmpleados] = useState<Array<{ id: string; nombre: string }>>([]);
  const [f, setF] = useState({ equipo: "", problemaReportado: "", tecnicoId: "", serieNumero: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api<Array<{ id: string; nombre: string }>>("/gestion/empleados").then(setEmpleados).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!clienteQ.trim()) { setClientes([]); return; }
    const t = setTimeout(() => { void api<Cliente[]>(`/gestion/terceros?rol=cliente&q=${encodeURIComponent(clienteQ)}`).then(setClientes).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [clienteQ, api]);

  async function crear() {
    if (!cliente) { setMsg({ ok: false, text: "Elige el cliente que trae el equipo." }); return; }
    setBusy(true); setMsg(null);
    try {
      // Si dan un número de serie, se resuelve para ligar la orden a esa unidad
      // (es lo que abre la garantía y da la trazabilidad de la venta).
      let serieId: string | undefined;
      if (f.serieNumero.trim()) {
        try {
          const s = await api<{ id: string }>(`/inventario/series/${encodeURIComponent(f.serieNumero.trim())}`);
          serieId = s.id;
        } catch { setMsg({ ok: false, text: `No existe la serie ${f.serieNumero.trim()}.` }); setBusy(false); return; }
      }
      const res = await authFetch("/servicios", {
        method: "POST",
        body: JSON.stringify({
          terceroId: cliente.id,
          equipo: f.equipo.trim() || undefined,
          problemaReportado: f.problemaReportado.trim() || undefined,
          tecnicoId: f.tecnicoId || undefined,
          serieId,
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      const o = await res.json();
      setMsg({ ok: true, text: `Orden ${o.numero} creada.` });
      setF({ equipo: "", problemaReportado: "", tecnicoId: "", serieNumero: "" }); setCliente(null); setClienteQ("");
      setReload((n) => n + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo crear: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  const abiertas = (ordenes ?? []).filter((o) => !["ENTREGADA", "CERRADA", "ANULADA"].includes(o.estado));

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Recibir equipo"}
        </button>
      } />

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat icon="wrench" label="Órdenes abiertas" value={String(abiertas.length)} tone="warning" />
        <Stat icon="hourglass" label="Esperando repuesto" value={String((ordenes ?? []).filter((o) => o.estado === "ESPERA_REPUESTO").length)} />
        <Stat icon="shield-check" label="Con garantía" value={String((ordenes ?? []).filter((o) => o.garantia).length)} tone="accent" />
      </div>

      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Recibir un equipo en el taller" icon="wrench">
          <div className="flex flex-col gap-3 p-2">
            <div className="relative">
              <label className={LABEL}>Cliente *</label>
              {cliente ? (
                <div className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                  <Icon name="user" size={14} className="text-brand" />
                  <span className="flex-1 truncate text-[14px]">{cliente.nombre}</span>
                  <span className="text-[12px] text-text-tertiary">{cliente.documento}</span>
                  <button onClick={() => setCliente(null)} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                </div>
              ) : (
                <>
                  <input className={FIELD} value={clienteQ} onChange={(e) => setClienteQ(e.target.value)} placeholder="Busca por nombre o documento…" />
                  {clientes.length > 0 && (
                    <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                      {clientes.map((c) => (
                        <li key={c.id}>
                          <button type="button" onClick={() => { setCliente(c); setClientes([]); setClienteQ(""); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                            <Icon name="user" size={14} className="text-brand" /><span className="flex-1 truncate">{c.nombre}</span><span className="text-[12px] text-text-tertiary">{c.documento}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div><label className={LABEL}>Equipo recibido</label><input className={FIELD} value={f.equipo} onChange={(e) => setF((s) => ({ ...s, equipo: e.target.value }))} placeholder="Ej: Pulidora Dewalt DWE4120, sin estuche" /></div>
              <div><label className={LABEL}>Técnico</label><select className={FIELD} value={f.tecnicoId} onChange={(e) => setF((s) => ({ ...s, tecnicoId: e.target.value }))}><option value="">Asignar después</option>{empleados.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}</select></div>
            </div>
            <div><label className={LABEL}>Falla que reporta el cliente</label><input className={FIELD} value={f.problemaReportado} onChange={(e) => setF((s) => ({ ...s, problemaReportado: e.target.value }))} placeholder="Ej: no enciende y huele a quemado" /></div>
            <div>
              <label className={LABEL}>N° de serie <span className="font-normal text-text-tertiary">(si el equipo lo vendimos nosotros)</span></label>
              <input className={`${FIELD} font-mono`} value={f.serieNumero} onChange={(e) => setF((s) => ({ ...s, serieNumero: e.target.value }))} placeholder="Abre la garantía y liga la orden con la venta" />
            </div>
            {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
            <button onClick={() => void crear()} disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="wrench" size={15} />} Crear orden
            </button>
          </div>
        </SheetCard>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Icon name="search" size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
          <input className={`${FIELD} pl-9`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por orden, equipo o cliente…" />
        </div>
        <select className={`${FIELD} w-auto`} value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todos los estados</option>
          {ESTADOS_OS.map((e) => <option key={e} value={e}>{bonito(e)}</option>)}
        </select>
      </div>

      <Card title={`Órdenes de trabajo${ordenes ? ` (${ordenes.length})` : ""}`} icon="wrench">
        {!ordenes ? <div className="p-6 text-center text-[14px] text-text-tertiary">Cargando…</div>
          : ordenes.length === 0 ? <div className="p-6 text-center text-[14px] text-text-tertiary">No hay órdenes con ese filtro.</div>
            : (
              <>
                <p className="px-1 pb-2 text-[12px] text-text-tertiary">Clic en una orden para trabajarla: diagnóstico, repuestos, mano de obra y entrega.</p>
                <Table
                  cols={[
                    { key: "num", label: "Orden" }, { key: "cliente", label: "Cliente" },
                    { key: "equipo", label: "Equipo" }, { key: "tec", label: "Técnico" },
                    { key: "total", label: "Total", align: "right" }, { key: "estado", label: "Estado", badge: true },
                  ]}
                  rows={ordenes.map((o) => ({
                    num: <span className="font-mono text-[13px] font-semibold">{o.numero}</span>,
                    cliente: o.cliente.nombre,
                    equipo: <span title={o.problemaReportado ?? ""}>{o.equipo ?? "—"}{o.garantia ? " 🛡" : ""}</span>,
                    tec: o.tecnico?.nombre ?? "—",
                    total: money(o.total),
                    estado: bonito(o.estado),
                  }))}
                  onRow={(_r, i) => void api<OrdenServicioDetalle>(`/servicios/${ordenes[i]!.id}`).then(setAbierta).catch(() => {})}
                />
              </>
            )}
      </Card>

      {abierta && (
        <OrdenServicioModal
          orden={abierta}
          onClose={() => setAbierta(null)}
          onCambio={(o) => setAbierta(o)}
          onRecargar={() => setReload((n) => n + 1)}
        />
      )}
    </>
  );
}

function OrdenServicioModal({ orden, onClose, onCambio, onRecargar }: {
  orden: OrdenServicioDetalle;
  onClose: () => void;
  onCambio: (o: OrdenServicioDetalle) => void;
  onRecargar: () => void;
}) {
  const api = useApi();
  const { authFetch } = useAuth();
  const router = useRouter();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [facturaVer, setFacturaVer] = useState<string | null>(null);
  const [diagnostico, setDiagnostico] = useState(orden.diagnostico ?? "");
  const [bodegas, setBodegas] = useState<{ id: string; nombre: string; codigo: string }[]>([]);
  const [bodegaId, setBodegaId] = useState("");
  const [repQ, setRepQ] = useState("");
  const [reps, setReps] = useState<Producto[]>([]);
  const [rep, setRep] = useState<{ producto: Producto; cantidad: string } | null>(null);
  const [mo, setMo] = useState({ descripcion: "", horas: "", valorHora: "" });
  const [anular, setAnular] = useState(false);
  const [motivo, setMotivo] = useState("");

  const editable = !["ENTREGADA", "CERRADA", "ANULADA"].includes(orden.estado);

  useEffect(() => { void api<{ id: string; nombre: string; codigo: string }[]>("/inventario/bodegas").then((b) => { setBodegas(b); setBodegaId((v) => v || b[0]?.id || ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!repQ.trim()) { setReps([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(repQ)}&limit=6`).then(setReps).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [repQ, api]);

  async function llamar(path: string, init: RequestInit) {
    setBusy(true); setErr("");
    try {
      const res = await authFetch(path, init);
      if (!res.ok) throw new Error(await mensajeError(res));
      const actualizada = (await res.json()) as OrdenServicioDetalle;
      onCambio(actualizada);
      onRecargar();
      return true;
    } catch (e) { setErr((e as Error).message); return false; }
    finally { setBusy(false); }
  }

  const cambiarEstado = (estado: string) => llamar(`/servicios/${orden.id}`, { method: "PATCH", body: JSON.stringify({ estado }) });
  const guardarDiagnostico = () => llamar(`/servicios/${orden.id}`, { method: "PATCH", body: JSON.stringify({ diagnostico }) });

  async function agregarRepuesto() {
    if (!rep || !bodegaId) { setErr("Elige el repuesto y la bodega."); return; }
    const udmId = rep.producto.udms?.find((u) => u.esBase)?.udm.id;
    if (!udmId) { setErr("El repuesto no tiene unidad base."); return; }
    const ok = await llamar(`/servicios/${orden.id}/materiales`, {
      method: "POST",
      body: JSON.stringify({ productoId: rep.producto.id, bodegaId, udmId, cantidad: Number(rep.cantidad) || 1 }),
    });
    if (ok) { setRep(null); setRepQ(""); }
  }

  async function agregarMo() {
    if (!mo.descripcion.trim() || !Number(mo.horas)) { setErr("Describe el trabajo y las horas."); return; }
    const ok = await llamar(`/servicios/${orden.id}/mano-obra`, {
      method: "POST",
      body: JSON.stringify({ descripcion: mo.descripcion.trim(), horas: Number(mo.horas), valorHora: Number(mo.valorHora) || 0 }),
    });
    if (ok) setMo({ descripcion: "", horas: "", valorHora: "" });
  }

  return (
    <>
    {facturaVer && <FacturaModal facturaId={facturaVer} onClose={() => setFacturaVer(null)} />}
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-3xl overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="wrench" size={16} className="text-brand" />
            <span className="font-mono">{orden.numero}</span>
            <span className="rounded-md bg-surface-2 px-2 py-0.5 text-[12px] font-semibold text-text-secondary">{bonito(orden.estado)}</span>
            {orden.garantia && <span className="rounded-md bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent">Garantía {bonito(orden.garantia.estado)}</span>}
          </h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <div className="space-y-4 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-border-subtle bg-canvas p-3 text-[14px]">
              <p className="font-semibold text-text-primary">{orden.cliente.nombre}</p>
              <p className="text-[12px] text-text-tertiary">{orden.cliente.documento}{orden.cliente.telefono ? ` · tel ${orden.cliente.telefono}` : ""}</p>
              <p className="mt-1 text-[13px] text-text-secondary">Recibido el {new Date(orden.creadoEn).toLocaleDateString("es-CO")}{orden.tecnico ? ` · técnico ${orden.tecnico.nombre}` : ""}</p>
            </div>
            <div className="rounded-lg border border-border-subtle bg-canvas p-3 text-[14px]">
              <p className="font-semibold text-text-primary">{orden.equipo ?? "Equipo sin describir"}</p>
              <p className="mt-1 text-[13px] text-text-secondary">{orden.problemaReportado ?? "Sin falla reportada"}</p>
              {orden.garantia?.serie && <p className="mt-1 font-mono text-[12px] text-text-tertiary">Serie {orden.garantia.serie.numeroSerie}</p>}
            </div>
          </div>

          {/* Estado */}
          {orden.siguientesEstados.filter((e) => e !== "ANULADA").length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-semibold text-text-secondary">Pasar a:</span>
              {orden.siguientesEstados.filter((e) => e !== "ANULADA").map((e) => (
                <button key={e} onClick={() => void cambiarEstado(e)} disabled={busy}
                  className="rounded-lg border border-border-default px-3 py-1.5 text-[13px] font-semibold text-text-secondary hover:bg-surface-2 disabled:opacity-60">
                  {bonito(e)}
                </button>
              ))}
            </div>
          )}

          {/* Diagnóstico */}
          <div>
            <label className={LABEL}>Diagnóstico del técnico</label>
            <textarea className={`${FIELD} min-h-[64px]`} value={diagnostico} onChange={(e) => setDiagnostico(e.target.value)} disabled={!editable} placeholder="Qué encontró al revisar" />
            {editable && <button onClick={() => void guardarDiagnostico()} disabled={busy} className="mt-2 rounded-lg border border-border-default px-3 py-1.5 text-[13px] font-semibold text-text-secondary hover:bg-surface-2">Guardar diagnóstico</button>}
          </div>

          {/* Repuestos */}
          <div>
            <h4 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-text-tertiary">Repuestos ({money(orden.totalMateriales)})</h4>
            {orden.materiales.length > 0 && (
              <Table
                cols={[{ key: "prod", label: "Repuesto" }, { key: "cant", label: "Cant.", align: "right" }, { key: "costo", label: "Costo unit.", align: "right" }, { key: "sub", label: "Subtotal", align: "right" }, { key: "acc", label: "" }]}
                rows={orden.materiales.map((m) => ({
                  prod: m.producto.nombre, cant: num(m.cantidad), costo: money(m.costoUnitario), sub: money(m.subtotal),
                  acc: editable ? (
                    <button onClick={() => void llamar(`/servicios/${orden.id}/materiales/${m.id}`, { method: "DELETE" })}
                      className="text-text-tertiary hover:text-error-text" title="Devolver al inventario"><Icon name="x" size={15} /></button>
                  ) : "",
                }))}
              />
            )}
            {editable && (
              <div className="mt-2 space-y-2 rounded-lg border border-border-subtle bg-canvas p-3">
                <p className="text-[12px] text-text-tertiary">El repuesto sale del inventario de esa bodega; si lo quitas, vuelve.</p>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <label className={LABEL}>Repuesto</label>
                    {rep ? (
                      <div className="flex items-center gap-2 rounded-lg border border-border-subtle bg-surface px-3 py-2">
                        <span className="flex-1 truncate text-[14px]">{rep.producto.nombre}</span>
                        <button onClick={() => setRep(null)} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={14} /></button>
                      </div>
                    ) : (
                      <>
                        <input className={FIELD} value={repQ} onChange={(e) => setRepQ(e.target.value)} placeholder="Busca el repuesto…" />
                        {reps.length > 0 && (
                          <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                            {reps.map((p) => (
                              <li key={p.id}><button type="button" onClick={() => { setRep({ producto: p, cantidad: "1" }); setReps([]); setRepQ(""); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2"><Icon name="package" size={14} className="text-brand" /><span className="flex-1 truncate">{p.nombre}</span><span className="text-[12px] text-text-tertiary">{p.sku}</span></button></li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </div>
                  <div><label className={LABEL}>Cant.</label><input type="number" min="0" step="any" className={`${FIELD} w-24`} value={rep?.cantidad ?? "1"} onChange={(e) => setRep((r) => r && { ...r, cantidad: e.target.value })} disabled={!rep} /></div>
                  <CampoBodega bodegas={bodegas} value={bodegaId} onChange={setBodegaId} etiqueta={(b) => b.codigo ?? b.nombre} />
                  <button onClick={() => void agregarRepuesto()} disabled={busy || !rep} className="rounded-lg bg-brand px-3 py-2.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">Usar repuesto</button>
                </div>
              </div>
            )}
          </div>

          {/* Mano de obra */}
          <div>
            <h4 className="mb-2 text-[13px] font-bold uppercase tracking-wide text-text-tertiary">Mano de obra ({money(orden.totalManoObra)})</h4>
            {orden.manoObra.length > 0 && (
              <Table
                cols={[{ key: "desc", label: "Trabajo" }, { key: "h", label: "Horas", align: "right" }, { key: "vh", label: "Valor hora", align: "right" }, { key: "sub", label: "Subtotal", align: "right" }, { key: "acc", label: "" }]}
                rows={orden.manoObra.map((m) => ({
                  desc: m.descripcion, h: num(m.horas), vh: money(m.valorHora), sub: money(m.subtotal),
                  acc: editable ? (
                    <button onClick={() => void llamar(`/servicios/${orden.id}/mano-obra/${m.id}`, { method: "DELETE" })} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                  ) : "",
                }))}
              />
            )}
            {editable && (
              <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-border-subtle bg-canvas p-3">
                <div className="min-w-[180px] flex-1"><label className={LABEL}>Trabajo</label><input className={FIELD} value={mo.descripcion} onChange={(e) => setMo((s) => ({ ...s, descripcion: e.target.value }))} placeholder="Ej: rebobinado de inducido" /></div>
                <div><label className={LABEL}>Horas</label><input type="number" min="0" step="any" className={`${FIELD} w-24`} value={mo.horas} onChange={(e) => setMo((s) => ({ ...s, horas: e.target.value }))} /></div>
                <div><label className={LABEL}>Valor hora</label><input type="number" min="0" step="any" className={`${FIELD} w-32`} value={mo.valorHora} onChange={(e) => setMo((s) => ({ ...s, valorHora: e.target.value }))} /></div>
                <button onClick={() => void agregarMo()} disabled={busy} className="rounded-lg bg-brand px-3 py-2.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">Sumar</button>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-canvas px-4 py-3">
            <span className="text-[14px] font-semibold text-text-secondary">Total del servicio (a costo)</span>
            <span className="text-[18px] font-bold text-brand">{money(orden.total)}</span>
          </div>

          {orden.facturaId ? (
            <div className="flex items-center gap-2 rounded-lg bg-success-soft px-3 py-2 text-[13px] font-semibold text-success-text">
              <Icon name="check" size={15} /> Esta orden ya fue facturada.
              <button onClick={() => setFacturaVer(orden.facturaId!)} className="underline">Ver la factura</button>
            </div>
          ) : orden.cobrable ? (
            <button
              onClick={() => router.push(`/pos?servicio=${orden.id}`)}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover"
            >
              <Icon name="shopping-cart" size={15} /> Cobrar en el POS
            </button>
          ) : (
            <p className="text-[12px] text-text-tertiary">
              El cobro se hace por el POS cuando la orden esté TERMINADA. Ahí los repuestos se facturan a precio de
              venta (aquí se ven a costo) y la mano de obra entra como servicio.
            </p>
          )}

          {err && <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text"><Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {err}</div>}

          {editable && (
            anular ? (
              <div className="space-y-2 rounded-lg border border-error-border bg-error-soft p-3">
                <label className={LABEL}>Motivo de la anulación</label>
                <input className={FIELD} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej: el cliente se llevó el equipo sin reparar" autoFocus />
                <p className="text-[12px] text-error-text">Se devolverán al inventario todos los repuestos consumidos.</p>
                <div className="flex gap-2">
                  <button onClick={() => setAnular(false)} className="rounded-lg border border-border-default bg-surface px-3 py-2 text-[13px] font-semibold text-text-secondary">Cancelar</button>
                  <button onClick={() => { if (motivo.trim()) void llamar(`/servicios/${orden.id}/anular`, { method: "POST", body: JSON.stringify({ motivo: motivo.trim() }) }); }}
                    disabled={busy || !motivo.trim()} className="rounded-lg bg-error-text px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-60">Confirmar anulación</button>
                </div>
              </div>
            ) : (
              <button onClick={() => setAnular(true)} className="flex items-center gap-1.5 rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-error-text hover:bg-error-soft">
                <Icon name="alert-triangle" size={14} /> Anular orden
              </button>
            )
          )}
        </div>
      </div>
    </div>
    </>
  );
}

type GarantiaRow = {
  id: string; estado: string; descripcion: string | null; creadoEn: string;
  serie: { id: string; numeroSerie: string; estado: string; producto: { sku: string; nombre: string } } | null;
  ordenServicio: { id: string; numero: string; estado: string; tercero: { nombre: string } } | null;
};

const ESTADOS_GARANTIA = ["ABIERTA", "EN_PROCESO", "RESUELTA", "RECHAZADA"];

function GarantiasView({ pathname }: { pathname: string }) {
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const [estado, setEstado] = useState("");
  const { data } = useFetch<GarantiaRow[]>(`/servicios/garantias${estado ? `?estado=${estado}` : ""}`, reload);
  const [err, setErr] = useState("");

  async function cambiar(id: string, nuevo: string) {
    setErr("");
    try {
      const res = await authFetch(`/servicios/garantias/${id}`, { method: "PATCH", body: JSON.stringify({ estado: nuevo }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setReload((n) => n + 1);
    } catch (e) { setErr((e as Error).message); }
  }

  return (
    <>
      <PageHead pathname={pathname} />
      <div className="mb-4 flex items-center gap-2">
        <select className={`${FIELD} w-auto`} value={estado} onChange={(e) => setEstado(e.target.value)}>
          <option value="">Todas</option>
          {ESTADOS_GARANTIA.map((e) => <option key={e} value={e}>{bonito(e)}</option>)}
        </select>
      </div>
      {err && <div className="mb-3 flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text"><Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {err}</div>}
      <Card title={`Garantías / RMA${data ? ` (${data.length})` : ""}`} icon="shield-check">
        {!data ? <div className="p-6 text-center text-[14px] text-text-tertiary">Cargando…</div>
          : data.length === 0 ? (
            <div className="p-6 text-center text-[14px] text-text-tertiary">
              No hay garantías. Se abren solas al recibir en el taller un equipo con número de serie nuestro.
            </div>
          ) : (
            <Table
              cols={[
                { key: "serie", label: "Serie" }, { key: "prod", label: "Producto" },
                { key: "orden", label: "Orden" }, { key: "cliente", label: "Cliente" },
                { key: "desc", label: "Reclamo" }, { key: "estado", label: "Estado", badge: true },
                { key: "acc", label: "" },
              ]}
              rows={data.map((g) => ({
                serie: <span className="font-mono text-[13px]">{g.serie?.numeroSerie ?? "—"}</span>,
                prod: g.serie?.producto.nombre ?? "—",
                orden: g.ordenServicio?.numero ?? "—",
                cliente: g.ordenServicio?.tercero.nombre ?? "—",
                desc: g.descripcion ?? "—",
                estado: bonito(g.estado),
                acc: ["RESUELTA", "RECHAZADA"].includes(g.estado) ? "" : (
                  <select
                    className="rounded-md border border-border-default bg-surface px-1.5 py-1 text-[12px] outline-none"
                    value=""
                    onChange={(e) => { if (e.target.value) void cambiar(g.id, e.target.value); }}
                  >
                    <option value="">Cambiar…</option>
                    {ESTADOS_GARANTIA.filter((x) => x !== g.estado).map((x) => <option key={x} value={x}>{bonito(x)}</option>)}
                  </select>
                ),
              }))}
            />
          )}
      </Card>
    </>
  );
}

/* ───────────────────────── POS ───────────────────────── */

type Cliente = { id: string; nombre: string; documento?: string | null; tipoDocumento?: string | null; listaPrecioId?: string | null; listaPrecio?: { nombre: string } | null };
type SedeBodega = { id: string; codigo: string; nombre: string; ciudad?: string | null };
type Caja = { id: string; nombre: string; fondoBase: string | number; bodega: SedeBodega; turnoAbierto: { cajero?: { nombre?: string | null; email?: string | null } } | null };
type Turno = { id: string; fondoInicial: string | number; abiertoEn: string; caja: { id: string; nombre: string; bodega: SedeBodega } };
type LineaPOS = {
  producto: Producto; udmId: string; cantidad: string; precio: string;
  /** Trazabilidad: solo se llenan si el producto la exige (ver TrazaLinea). */
  loteId?: string; serieIds?: string[];
};
/** Propuesta de cobro de una orden de taller: repuestos + mano de obra. */
type CobroServicio = {
  ordenId: string; numero: string; estado: string; cobrable: boolean;
  cliente: Cliente | null;
  lineas: Array<{ tipo: "repuesto" | "mano_obra"; productoId: string; sku: string; nombre: string; udmId: string; udm: string; cantidad: number; precioUnitario: number; subtotal: number; producto: Producto }>;
  subtotal: number;
  avisos: string[];
};
type VentaResult = {
  id: string;
  estado: string; subtotal: string | number; impuestoTotal: string | number; total: string | number;
  documentoFiscal?: { prefijo: string; numero: number; estado: string; cufe: string | null } | null;
};

const METODOS_PAGO = [
  { v: "EFECTIVO", label: "Efectivo" },
  { v: "TRANSFERENCIA", label: "Transferencia" },
  { v: "DATAFONO", label: "Datáfono" },
  { v: "CHEQUE", label: "Cheque" },
] as const;

function ivaTarifa(clas?: string): number {
  if (clas === "GRAVADO_5") return 0.05;
  if (clas === "EXENTO" || clas === "EXCLUIDO") return 0;
  return 0.19; // GRAVADO_19 y default del backend
}

/**
 * Selector de trazabilidad de una línea del carrito.
 *
 * Solo aparece cuando el producto lo exige, para no estorbar en la venta normal:
 *  - maneja lote  → elegir de cuál despachar; por omisión el backend aplica FEFO
 *                   (vence primero, sale primero), así que se puede dejar en automático.
 *  - maneja serie → hay que marcar exactamente las unidades que se entregan, porque
 *                   cada número identifica un equipo concreto y de ahí sale la garantía.
 */
function TrazaLinea({ linea, bodegaId, onCambio }: {
  linea: LineaPOS;
  bodegaId: string;
  onCambio: (cambio: Partial<LineaPOS>) => void;
}) {
  const api = useApi();
  const { producto } = linea;
  const necesita = producto.manejaLote || producto.manejaSerie;
  const [lotes, setLotes] = useState<Array<{ id: string; codigo: string; fechaVencimiento: string | null; diasParaVencer: number | null; disponible: number }>>([]);
  const [series, setSeries] = useState<SerieRow[]>([]);

  useEffect(() => {
    if (!producto.manejaLote) return;
    void api<typeof lotes>(`/inventario/lotes/disponibles?productoId=${producto.id}&bodegaId=${bodegaId}`).then(setLotes).catch(() => {});
  }, [api, producto.id, producto.manejaLote, bodegaId]);

  useEffect(() => {
    if (!producto.manejaSerie) return;
    void api<SerieRow[]>(`/inventario/series?productoId=${producto.id}&estado=DISPONIBLE`).then(setSeries).catch(() => {});
  }, [api, producto.id, producto.manejaSerie]);

  if (!necesita) return null;

  const cantidad = Number(linea.cantidad) || 0;
  const elegidas = linea.serieIds ?? [];

  function toggleSerie(id: string) {
    const ya = elegidas.includes(id);
    // Al llegar al tope se deja de agregar: el backend exige tantas series como
    // unidades, y es más claro frenar aquí que fallar al cobrar.
    if (!ya && elegidas.length >= cantidad) return;
    onCambio({ serieIds: ya ? elegidas.filter((x) => x !== id) : [...elegidas, id] });
  }

  return (
    <div className="mt-2 space-y-2 border-t border-border-subtle pt-2">
      {producto.manejaLote && (
        <div className="flex items-center gap-2">
          <Icon name="layers" size={13} className="shrink-0 text-text-tertiary" />
          <span className="text-[12px] text-text-tertiary">Lote</span>
          <select
            value={linea.loteId ?? ""}
            onChange={(e) => onCambio({ loteId: e.target.value || undefined })}
            className="min-w-0 flex-1 rounded-md border border-border-default bg-surface px-2 py-1 text-[12px] outline-none focus:border-border-focus"
          >
            <option value="">Automático (el que vence primero)</option>
            {lotes.map((lo) => (
              <option key={lo.id} value={lo.id}>
                {lo.codigo} · {num(lo.disponible)} disp.
                {lo.diasParaVencer !== null ? (lo.diasParaVencer < 0 ? ` · vencido` : ` · vence en ${lo.diasParaVencer} d`) : ""}
              </option>
            ))}
          </select>
          {lotes.length === 0 && <span className="text-[11px] text-warning-text">sin lotes con saldo</span>}
        </div>
      )}

      {producto.manejaSerie && (
        <div>
          <div className="mb-1 flex items-center gap-2">
            <Icon name="shield-check" size={13} className="shrink-0 text-text-tertiary" />
            <span className="text-[12px] text-text-tertiary">Series a entregar</span>
            <span className={`text-[12px] font-semibold ${elegidas.length === cantidad ? "text-success-text" : "text-warning-text"}`}>
              {elegidas.length} de {cantidad}
            </span>
          </div>
          {series.length === 0 ? (
            <p className="text-[11px] text-warning-text">No hay unidades con serie disponibles de este producto.</p>
          ) : (
            <div className="flex flex-wrap gap-1">
              {series.map((s) => {
                const sel = elegidas.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleSerie(s.id)}
                    className={`rounded-md border px-2 py-1 font-mono text-[12px] ${sel ? "border-brand bg-brand text-white" : "border-border-default bg-surface text-text-secondary hover:bg-surface-2"}`}
                  >
                    {s.numeroSerie}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A quién se le factura.
 *
 * Vive en el POS y no dentro del checkout porque en el mostrador táctil el
 * cliente se elige MIENTRAS se arma el carrito: es lo que decide la lista de
 * precios y si la venta puede ir a crédito, y preguntarlo al final obligaba a
 * volver atrás cuando la respuesta cambiaba los precios.
 */
type ClienteElegido =
  | { modo: "final" }
  | { modo: "registrado"; cliente: Cliente }
  | { modo: "ocasional"; datos: { tipoDocumento: string; documento: string; nombre: string; email?: string } };

function nombreCliente(c: ClienteElegido): string {
  if (c.modo === "final") return "Consumidor final";
  if (c.modo === "registrado") return c.cliente.nombre;
  return c.datos.nombre;
}

function detalleCliente(c: ClienteElegido): string {
  if (c.modo === "final") return "Factura a NIT 222222222222 · toca para cambiar";
  if (c.modo === "ocasional") return `${c.datos.tipoDocumento} ${c.datos.documento} · ocasional`;
  const doc = c.cliente.documento ? `${c.cliente.tipoDocumento ?? "Doc"} ${c.cliente.documento}` : null;
  const lista = c.cliente.listaPrecio?.nombre ? `lista ${c.cliente.listaPrecio.nombre}` : null;
  return [doc, lista].filter(Boolean).join(" · ") || "Cliente registrado";
}

/**
 * Selector de cliente del POS. Los tres modos son exactamente los que acepta
 * `POST /ventas`: consumidor final (lo normal en mostrador), un tercero
 * registrado —que puede traer lista de precios y crédito— o un ocasional, cuyos
 * datos van SOLO en la factura y no crean un cliente en la base.
 */
function ClientePickerModal({ valor, onElegir, onCerrar }: {
  valor: ClienteElegido;
  onElegir: (c: ClienteElegido) => void;
  onCerrar: () => void;
}) {
  const api = useApi();
  const [modo, setModo] = useState<ClienteElegido["modo"]>(valor.modo);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Cliente[]>([]);
  const [ocasional, setOcasional] = useState(
    valor.modo === "ocasional"
      ? { tipoDocumento: valor.datos.tipoDocumento, documento: valor.datos.documento, nombre: valor.datos.nombre, email: valor.datos.email ?? "" }
      : { tipoDocumento: "CC", documento: "", nombre: "", email: "" },
  );
  const [err, setErr] = useState("");

  useEffect(() => {
    if (modo !== "registrado" || !q.trim()) { setResults([]); return; }
    const t = setTimeout(() => {
      void api<Cliente[]>(`/gestion/terceros?rol=cliente&q=${encodeURIComponent(q)}`).then(setResults).catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  }, [q, modo, api]);

  function guardarOcasional() {
    const documento = ocasional.documento.trim();
    const nombre = ocasional.nombre.trim();
    if (!documento || !nombre) { setErr("Ingresa documento y nombre del cliente ocasional."); return; }
    onElegir({
      modo: "ocasional",
      datos: { tipoDocumento: ocasional.tipoDocumento, documento, nombre, ...(ocasional.email.trim() ? { email: ocasional.email.trim() } : {}) },
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onClick={onCerrar}>
      <div className="flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="text-[14px] font-bold text-text-primary">¿A quién se le factura?</h3>
          <button onClick={onCerrar} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <div className="flex flex-1 flex-col gap-3 overflow-auto p-4">
          <div className="grid grid-cols-3 gap-1.5">
            {([["final", "Consumidor final"], ["registrado", "Registrado"], ["ocasional", "Ocasional"]] as const).map(([m, label]) => (
              <button key={m} type="button" onClick={() => { setModo(m); setErr(""); }} className={`rounded-lg border px-2 py-2.5 text-[13px] font-semibold transition-colors ${modo === m ? "border-brand bg-brand-soft text-brand" : "border-border-default text-text-secondary hover:bg-surface-2"}`}>{label}</button>
            ))}
          </div>

          {modo === "final" && (
            <>
              <p className="text-[13px] text-text-tertiary">Factura a NIT 222222222222 · Consumidor final (sin datos). Es lo normal en el mostrador.</p>
              <button type="button" onClick={() => onElegir({ modo: "final" })} className="flex h-9 items-center justify-center gap-2 rounded-md bg-brand text-[13px] font-bold text-white hover:bg-brand-hover">
                <Icon name="check" size={14} /> Usar consumidor final
              </button>
            </>
          )}

          {modo === "registrado" && (
            <div className="relative">
              <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
              <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus placeholder="Busca por nombre o documento…" className={`${FIELD} h-9 pl-8`} />
              {results.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1">
                  {results.map((c) => (
                    <li key={c.id}>
                      <button type="button" onClick={() => onElegir({ modo: "registrado", cliente: c })} className="flex w-full items-center gap-2.5 rounded-lg border border-border-subtle px-3 py-2 text-left hover:bg-surface-2">
                        <Icon name="contact" size={15} className="shrink-0 text-brand" />
                        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-text-primary">{c.nombre}</span>
                        {c.listaPrecio?.nombre && <span className="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-semibold text-brand">{c.listaPrecio.nombre}</span>}
                        {c.documento && <span className="shrink-0 text-[12px] text-text-tertiary">{c.documento}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {q.trim() && results.length === 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const t = q.trim();
                    const esDoc = /^[\d.-]+$/.test(t);
                    setOcasional((s) => ({ ...s, documento: esDoc ? t.replace(/[.-]/g, "") : s.documento, nombre: esDoc ? s.nombre : t }));
                    setModo("ocasional"); setQ("");
                  }}
                  className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand-soft px-3 py-2.5 text-[13px] font-semibold text-brand hover:bg-brand hover:text-white"
                >
                  <Icon name="user-plus" size={14} /> Usar «{q.trim()}» como ocasional
                </button>
              )}
            </div>
          )}

          {modo === "ocasional" && (
            <div className="flex flex-col gap-2">
              <div className="flex gap-2">
                <select value={ocasional.tipoDocumento} onChange={(e) => setOcasional((s) => ({ ...s, tipoDocumento: e.target.value }))} className="rounded-lg border border-border-default bg-surface px-2 py-2 text-[13px] outline-none focus:border-border-focus">
                  {["CC", "NIT", "CE", "PASAPORTE", "TI", "NUIP"].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <input value={ocasional.documento} onChange={(e) => setOcasional((s) => ({ ...s, documento: e.target.value }))} placeholder="N° documento" className={FIELD} />
              </div>
              <input value={ocasional.nombre} onChange={(e) => setOcasional((s) => ({ ...s, nombre: e.target.value }))} placeholder="Nombre / razón social" className={FIELD} />
              <input value={ocasional.email} onChange={(e) => setOcasional((s) => ({ ...s, email: e.target.value }))} placeholder="Correo (opcional)" className={FIELD} />
              <p className="text-[12px] text-text-tertiary">Sale a su nombre; no se guarda como cliente.</p>
              <button type="button" onClick={guardarOcasional} className="flex h-9 items-center justify-center gap-2 rounded-md bg-brand text-[13px] font-bold text-white hover:bg-brand-hover">
                <Icon name="check" size={14} /> Usar este cliente
              </button>
            </div>
          )}

          {err && <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text"><Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {err}</div>}
        </div>
      </div>
    </div>
  );
}

/** Punto de venta anclado a un turno de caja: la sede/bodega sale del turno, no de un select. */
function POSVenta({ turno, onCerrar }: { turno: Turno; onCerrar: () => void }) {
  const api = useApi();

  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [cart, setCart] = useState<LineaPOS[]>([]);
  const [venta, setVenta] = useState<VentaResult | null>(null);
  const [cotGuardada, setCotGuardada] = useState<{ numero: string; validaHasta: string } | null>(null);
  const [cerrando, setCerrando] = useState(false);
  const [sangria, setSangria] = useState(false);
  const [facturaVer, setFacturaVer] = useState<string | null>(null);
  const [checkout, setCheckout] = useState(false);
  const [scanMsg, setScanMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** productoId → saldo en la bodega del turno (UDM base). */
  const [stockCarrito, setStockCarrito] = useState<Record<string, number>>({});
  const searchRef = useRef<HTMLInputElement>(null);

  /** Rejilla del mostrador: categoría activa (null = más vendidos) y su contenido. */
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [catSel, setCatSel] = useState<string | null>(null);
  const [rejilla, setRejilla] = useState<Producto[]>([]);
  const [cargandoRejilla, setCargandoRejilla] = useState(true);

  /** A quién se le factura y, si es cotización, hasta cuándo vale. Se eligen
      aquí y no dentro del checkout: ver `ClientePickerModal`. */
  const [cliente, setCliente] = useState<ClienteElegido>({ modo: "final" });
  const [pickCliente, setPickCliente] = useState(false);
  const [diasValidez, setDiasValidez] = useState("15");

  // Documento: venta (cobra, DIAN) o cotización (no toca stock/DIAN, con vigencia).
  const [modoDoc, setModoDoc] = useState<"venta" | "cotizacion">("venta");
  const [cotizacionId, setCotizacionId] = useState<string | null>(null); // origen al convertir
  const [pedidoId, setPedidoId] = useState<string | null>(null); // origen al entregar un pedido
  const [servicioOs, setServicioOs] = useState<{ id: string; numero: string } | null>(null); // cobro del taller
  const searchParams = useSearchParams();

  // Al llegar con ?cotizacion=<id> (convertir), carga sus ítems en el carrito.
  useEffect(() => {
    const id = searchParams.get("cotizacion");
    if (!id) return;
    void api<{ id: string; lineas: Array<{ cantidad: string; precioUnitario: string; udmId: string; producto: Producto }>; tercero: Cliente | null }>(`/cotizaciones/${id}`)
      .then((c) => {
        setModoDoc("venta"); setCotizacionId(c.id);
        setCart(c.lineas.map((l) => ({ producto: l.producto, udmId: l.udmId, cantidad: String(Number(l.cantidad)), precio: String(Number(l.precioUnitario)) })));
        if (c.tercero) setCliente({ modo: "registrado", cliente: c.tercero });
      })
      .catch(() => {});
  }, [searchParams, api]);

  // Al llegar con ?pedido=<id> (entregar), carga lo que TODAVÍA ESTÁ PENDIENTE
  // (precio del producto). Un encargo se puede entregar por partes, así que lo
  // ya despachado en una entrega anterior no vuelve al carrito: se cobraría dos
  // veces y saldría del inventario dos veces.
  useEffect(() => {
    const id = searchParams.get("pedido");
    if (!id) return;
    void api<{ id: string; lineas: Array<{ cantidad: string; cantidadEntregada: string; udmId: string; producto: Producto }>; tercero: Cliente | null }>(`/pedidos/${id}`)
      .then((p) => {
        setModoDoc("venta"); setPedidoId(p.id);
        setCart(
          p.lineas
            .map((l) => ({ ...l, pendiente: Number(l.cantidad) - Number(l.cantidadEntregada ?? 0) }))
            .filter((l) => l.pendiente > 0)
            .map((l) => ({ producto: l.producto, udmId: l.udmId, cantidad: String(l.pendiente), precio: String(Number(l.producto.precioVenta ?? 0)) })),
        );
        if (p.tercero) setCliente({ modo: "registrado", cliente: p.tercero });
      })
      .catch(() => {});
  }, [searchParams, api]);

  // Al llegar con ?servicio=<id> (cobrar el taller), carga los repuestos usados
  // y la mano de obra. El backend no vuelve a descontar los repuestos: ya
  // salieron del inventario cuando se hizo la reparación.
  useEffect(() => {
    const id = searchParams.get("servicio");
    if (!id) return;
    void api<CobroServicio>(`/servicios/${id}/cobro`)
      .then((c) => {
        setModoDoc("venta"); setServicioOs({ id: c.ordenId, numero: c.numero });
        setCart(c.lineas.map((l) => ({ producto: l.producto, udmId: l.udmId, cantidad: String(l.cantidad), precio: String(l.precioUnitario) })));
        if (c.cliente) setCliente({ modo: "registrado", cliente: c.cliente });
        if (c.avisos.length) setScanMsg({ ok: false, text: c.avisos.join(" ") });
      })
      .catch(() => {});
  }, [searchParams, api]);

  // Sugerencias desde la PRIMERA letra, con el saldo de esta sede: el cajero
  // tiene que ver si hay existencias al elegir, no cuando el kardex rechaza el
  // cobro. El backend ordena por relevancia (ver buscarProductos).
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => {
      void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=8&bodegaId=${turno.caja.bodega.id}`)
        .then(setResults).catch(() => {});
    }, 150);
    return () => clearTimeout(t);
  }, [q, api, turno.caja.bodega.id]);

  useEffect(() => {
    // `soloConActivos`: el mostrador solo enseña categorías con algo que
    // vender, y ya vienen ordenadas por surtido (ver `listarCategorias`).
    void api<Categoria[]>("/inventario/categorias?soloConActivos=1").then(setCategorias).catch(() => {});
  }, [api]);

  /*
    Rejilla del mostrador. Se vuelve a pedir tras cada venta (`venta` en las
    dependencias) porque los saldos que pinta cada ficha acaban de cambiar: sin
    eso, el cajero seguiría viendo «12 disp.» de lo que él mismo acaba de vender.
  */
  useEffect(() => {
    let vivo = true;
    setCargandoRejilla(true);
    const qs = new URLSearchParams({ bodegaId: turno.caja.bodega.id, limit: "24" });
    if (catSel) qs.set("categoriaId", catSel);
    void api<Producto[]>(`/inventario/mostrador?${qs.toString()}`)
      .then((r) => { if (vivo) setRejilla(r); })
      .catch(() => { if (vivo) setRejilla([]); })
      .finally(() => { if (vivo) setCargandoRejilla(false); });
    return () => { vivo = false; };
  }, [api, catSel, turno.caja.bodega.id, venta]);

  /**
   * Stock del carrito, consultado al backend cada vez que cambian los
   * productos (y tras cada venta). No basta con el `stock` que trajo la
   * búsqueda: al carrito también se llega por escáner, cotización, pedido u
   * orden de taller, y esos caminos no pasan por el buscador.
   */
  const idsCarrito = [...new Set(cart.map((l) => l.producto.id))].sort().join(",");
  useEffect(() => {
    if (!idsCarrito) { setStockCarrito({}); return; }
    let ok = true;
    void api<Array<{ productoId: string; cantidad: string }>>(
      `/inventario/stock?bodegaId=${turno.caja.bodega.id}&productoIds=${idsCarrito}`,
    )
      .then((rows) => {
        if (!ok) return;
        const m: Record<string, number> = {};
        // Un producto sin fila de saldo en esta bodega tiene 0, no "desconocido".
        for (const id of idsCarrito.split(",")) m[id] = 0;
        for (const r of rows) m[r.productoId] = Number(r.cantidad);
        setStockCarrito(m);
      })
      .catch(() => ok && setStockCarrito({}));
    return () => { ok = false; };
  }, [idsCarrito, api, turno.caja.bodega.id, venta]);

  function addProducto(p: Producto, opts?: { cantidad?: number; udmId?: string; reemplazar?: boolean }) {
    setVenta(null); setCotGuardada(null);
    const cantidad = opts?.cantidad ?? 1;
    const udmId = opts?.udmId || p.udms?.find((u) => u.esBase)?.udm?.id || "";
    setCart((c) => {
      const i = c.findIndex((l) => l.producto.id === p.id && l.udmId === udmId);
      if (i >= 0) return c.map((l, j) => j === i ? { ...l, cantidad: opts?.reemplazar ? String(cantidad) : String(Number(l.cantidad) + cantidad) } : l);
      return [...c, { producto: p, udmId, cantidad: String(cantidad), precio: String(Number(p.precioVenta ?? 0)) }];
    });
    setQ(""); setResults([]); searchRef.current?.focus();
  }

  // Escáner (RF-POS-10/11): al presionar Enter con un código numérico, resuelve
  // el producto (o etiqueta de balanza con peso embebido) y lo agrega al carrito.
  async function escanear(codigo: string) {
    const cod = codigo.trim();
    if (!/^\d{6,}$/.test(cod)) return false; // no parece código; deja la búsqueda normal
    try {
      const r = await api<{ producto: Producto; cantidad: number; udmId: string; esBascula: boolean }>(`/inventario/productos/por-codigo?codigo=${encodeURIComponent(cod)}`);
      addProducto(r.producto, { cantidad: r.cantidad, udmId: r.udmId, reemplazar: r.esBascula });
      setScanMsg({ ok: true, text: `${r.producto.nombre}${r.esBascula ? ` · ${r.cantidad} (báscula)` : ""}` });
      return true;
    } catch {
      setScanMsg({ ok: false, text: `Sin producto para el código ${cod}` });
      setQ(""); setResults([]);
      return true;
    }
  }
  const setLinea = (i: number, patch: Partial<LineaPOS>) => setCart((c) => c.map((l, j) => j === i ? { ...l, ...patch } : l));
  const delLinea = (i: number) => setCart((c) => c.filter((_, j) => j !== i));

  const subtotal = cart.reduce((a, l) => a + Number(l.precio) * Number(l.cantidad), 0);
  const iva = cart.reduce((a, l) => a + Number(l.precio) * Number(l.cantidad) * ivaTarifa(l.producto.clasificacionIva), 0);
  const total = subtotal + iva;

  /**
   * Líneas con series incompletas. Una cotización no entrega nada, así que solo
   * se exige en la venta; se avisa aquí y no al confirmar, para que el cajero
   * corrija en el carrito, que es donde están los botones de las series.
   */
  const seriesFaltantes = modoDoc === "venta"
    ? cart.filter((l) => l.producto.manejaSerie && (l.serieIds?.length ?? 0) !== (Number(l.cantidad) || 0))
    : [];

  const factorDe = (l: LineaPOS) =>
    Number(l.producto.udms?.find((u) => u.udm.id === l.udmId)?.factor ?? 1) || 1;

  /**
   * Faltantes de existencias, en UDM base y sumando todas las líneas del mismo
   * producto (el carrito puede traerlo en caja y en unidad a la vez).
   *
   * No aplica a la cotización (no entrega nada), al cobro de una orden de
   * taller (los repuestos YA salieron del inventario al repararla) ni a los
   * productos de servicio (nunca tocan el kardex). El backend sigue siendo la
   * autoridad —el kardex rechaza la sobreventa con 409—; esto existe para que
   * el cajero se entere al armar el carrito y no frente al cliente al cobrar.
   */
  const faltantes = (() => {
    if (modoDoc !== "venta" || servicioOs) return [];
    const pedido = new Map<string, { nombre: string; pide: number; hay: number; udm: string }>();
    for (const l of cart) {
      const p = l.producto;
      if (p.esServicio) continue;
      const hay = stockCarrito[p.id];
      if (hay === undefined) continue; // todavía no se sabe: no se bloquea a ciegas
      const e = pedido.get(p.id) ?? {
        nombre: p.nombre, pide: 0, hay,
        udm: p.udms?.find((u) => u.esBase)?.udm.codigo ?? "und",
      };
      e.pide += (Number(l.cantidad) || 0) * factorDe(l);
      pedido.set(p.id, e);
    }
    return [...pedido.values()].filter((x) => x.pide > x.hay);
  })();

  function abrirCheckout() {
    if (cart.length === 0 || seriesFaltantes.length > 0 || faltantes.length > 0) return;
    setVenta(null); setCotGuardada(null); setCheckout(true);
  }

  function limpiar() {
    setCart([]); setCotizacionId(null); setPedidoId(null); setCliente({ modo: "final" }); setModoDoc("venta");
  }

  // Ojo con las dependencias: el handler captura `abrirCheckout`, que a su vez
  // mira faltantes de stock y de series. Si solo se re-registrara al cambiar
  // `cart.length`, editar una cantidad (o marcar series) dejaría un handler
  // viejo y F12 se saltaría el bloqueo que el botón sí respeta.
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "F12" && !checkout) { e.preventDefault(); abrirCheckout(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [checkout, cart, stockCarrito, modoDoc, servicioOs]);

  const puedeCotizar = !cotizacionId && !pedidoId && !servicioOs; // al convertir/entregar/cobrar taller solo aplica venta

  /*
    Chips de categoría: solo las RAÍZ, y en el orden que manda el backend (por
    surtido, no alfabético). Enseñar padre e hija a la vez sería repetir el
    mismo destino dos veces: al filtrar por la padre ya entran las hijas (ver
    `categoriaConDescendientes`). Si el catálogo no usa jerarquía, no hay raíces
    distintas y se enseñan todas.
  */
  const raices = categorias.filter((c) => !c.padreId);
  const chipsCategorias = raices.length > 0 ? raices : categorias;

  // Buscando, los resultados OCUPAN la rejilla en vez de caer en un desplegable
  // flotante: en pantalla táctil un menú de 32 px sobre el carrito es imposible
  // de acertar, y la ficha grande ya es el gesto que el cajero conoce.
  const buscando = q.trim().length > 0;
  const mostrados = buscando ? results : rejilla;
  const itemsCarrito = cart.reduce((a, l) => a + Number(l.cantidad), 0);
  const validaHasta = new Date(Date.now() + (Number(diasValidez) || 15) * 86_400_000)
    .toLocaleDateString("es-CO", { day: "numeric", month: "long" });

  /** ± de una línea. Nunca baja de 1: para quitarla está la ✕, que no se pulsa sin querer. */
  const sumarCantidad = (i: number, delta: number) => {
    const actual = Number(cart[i]?.cantidad) || 0;
    setLinea(i, { cantidad: String(Number(Math.max(1, actual + delta).toFixed(4))) });
  };

  return (
    <>
      {sangria && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/50 p-4" onClick={() => setSangria(false)}>
          <div className="mt-10 w-full max-w-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex justify-end">
              <button onClick={() => setSangria(false)} className="rounded-lg bg-surface px-2 py-1 text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
            </div>
            <SangriaForm turno={turno} onHecho={() => {}} />
          </div>
        </div>
      )}
      {cerrando && <CerrarTurnoModal turno={turno} onClose={() => setCerrando(false)} onCerrado={onCerrar} />}
      {facturaVer && <FacturaModal facturaId={facturaVer} onClose={() => setFacturaVer(null)} />}
      {pickCliente && (
        <ClientePickerModal
          valor={cliente}
          onCerrar={() => setPickCliente(false)}
          onElegir={(c) => { setCliente(c); setPickCliente(false); }}
        />
      )}
      {checkout && (
        <CheckoutModal
          turno={turno}
          modoDoc={modoDoc}
          cart={cart}
          cotizacionId={cotizacionId}
          pedidoId={pedidoId}
          ordenServicioId={servicioOs?.id ?? null}
          cliente={cliente}
          diasValidez={diasValidez}
          onClose={() => setCheckout(false)}
          onVenta={(v) => { setVenta(v); limpiar(); setCheckout(false); }}
          onCotizacion={(c) => { setCotGuardada(c); limpiar(); setCheckout(false); }}
        />
      )}

      {/*
        El POS ocupa el alto COMPLETO del área de contenido: los márgenes
        negativos anulan el padding del layout. Y no lleva `PageHead` a
        propósito —la migaja ya la pinta la barra superior—: esos 86 px de
        cabecera decorativa son, en el mostrador, dos fichas más de catálogo.

        ⚠️ Los márgenes tienen que espejar EXACTAMENTE el padding de `<main>`
        en `(app)/layout.tsx` (p-4 / md:p-6 / lg:px-1 lg:pb-2 lg:pt-5). Si no
        coinciden, el POS se sale del área y el layout lo recorta: el carrito
        pierde el total y el botón de cobrar. En escritorio flota como un panel
        más, alineado con la barra superior y a 12 px de ella (el gap del marco).
      */}
      <div className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6 lg:-mx-1 lg:-mb-2 lg:-mt-2 lg:overflow-hidden lg:rounded-2xl lg:border lg:border-border-subtle lg:bg-surface glass-panel">

        {/* Franja del turno: lo único del POS que no cabe en la barra superior. */}
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border-subtle bg-surface px-3">
          <span className="flex min-w-0 items-center gap-1.5 rounded-md border border-border-subtle bg-canvas px-2 py-0.5 text-[12px]">
            <span className="h-2 w-2 shrink-0 rounded-full bg-success-text" />
            <span className="truncate font-semibold text-text-primary">{turno.caja.nombre}</span>
            <span className="hidden whitespace-nowrap text-text-tertiary sm:inline">· {turno.caja.bodega.nombre}</span>
          </span>
          <div className="flex-1" />
          <button onClick={() => setSangria(true)} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border-default px-2 py-0.5 text-[12px] font-semibold text-text-secondary hover:bg-surface-2">
            <Icon name="dollar-sign" size={12} /> Sangría
          </button>
          <button onClick={() => setCerrando(true)} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border-default px-2 py-0.5 text-[12px] font-semibold text-text-secondary hover:bg-surface-2">
            <Icon name="lock" size={12} /> Cerrar turno
          </button>
        </div>

        {/* En pantallas angostas el carrito va DEBAJO del catálogo: con sus
            372 px al lado, en un teléfono el catálogo quedaba en 20 px. */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">

          {/* ── Catálogo táctil ── */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-3">

            <div className="shrink-0">
              <div className="relative">
                <Icon name="search" size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
                <input
                  ref={searchRef}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void escanear(q).then((hecho) => { if (hecho) setTimeout(() => setScanMsg(null), 2500); }); } }}
                  autoFocus
                  placeholder="Escanea el código o busca por nombre, SKU o código…"
                  className="h-9 w-full rounded-md border border-border-default bg-surface pl-8 pr-8 text-[14px] text-text-primary outline-none transition-colors placeholder:text-text-tertiary focus:border-brand"
                />
                {buscando && (
                  <button onClick={() => { setQ(""); setResults([]); searchRef.current?.focus(); }} aria-label="Limpiar búsqueda" className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-text-tertiary hover:bg-surface-2">
                    <Icon name="x" size={14} />
                  </button>
                )}
              </div>
              {scanMsg && (
                <div className={`mt-1.5 flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] font-medium ${scanMsg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                  <Icon name={scanMsg.ok ? "check" : "alert-circle"} size={13} /> {scanMsg.text}
                </div>
              )}
            </div>

            {/* Categorías: el camino de quien no se sabe los códigos. */}
            <div className="no-scrollbar mt-3 flex shrink-0 gap-2 overflow-x-auto">
              <button
                onClick={() => setCatSel(null)}
                className={`flex h-7 shrink-0 items-center rounded-full border px-3 text-[12px] font-semibold transition-colors ${catSel === null ? "border-brand bg-brand text-white" : "border-border-default bg-surface text-text-secondary hover:bg-surface-2"}`}
              >
                Más vendidos
              </button>
              {chipsCategorias.map((c) => (
                <button
                  key={c.id}
                  onClick={() => setCatSel(c.id)}
                  className={`flex h-7 shrink-0 items-center rounded-full border px-3 text-[12px] font-semibold transition-colors ${catSel === c.id ? "border-brand bg-brand text-white" : "border-border-default bg-surface text-text-secondary hover:bg-surface-2"}`}
                >
                  {c.nombre}
                </button>
              ))}
            </div>

            <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
              {mostrados.length === 0 ? (
                <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-border-default p-6 text-center text-[13px] text-text-tertiary">
                  {buscando
                    ? `Ningún producto coincide con «${q.trim()}».`
                    : cargandoRejilla
                      ? "Cargando el catálogo…"
                      : catSel
                        ? "Esta categoría no tiene productos activos."
                        : "Todavía no hay productos activos en el catálogo."}
                </div>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(138px,1fr))] gap-2 pb-1">
                  {mostrados.map((p) => {
                    // Los servicios (mano de obra) no tienen existencias:
                    // enseñarles «0 disp.» haría creer que no se pueden vender.
                    const hay = p.esServicio || p.stock === undefined ? null : Number(p.stock);
                    const agotado = hay !== null && hay <= 0;
                    const bajo = hay !== null && hay > 0 && hay <= Number(p.stockMinimo ?? 0);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProducto(p)}
                        className={`flex h-[132px] flex-col overflow-hidden rounded-md border bg-surface text-left shadow-sm transition-colors hover:border-brand ${agotado ? "border-error-soft" : bajo ? "border-warning-soft" : "border-border-subtle"}`}
                      >
                        <ImagenProducto
                          productoId={p.id}
                          alt={p.nombre}
                          className="min-h-0 w-full flex-1"
                          rounded=""
                          icono={p.esServicio ? "wrench" : "package"}
                          iconoSize={24}
                        />
                        <span className="flex flex-col gap-0.5 px-2 pb-2 pt-1.5">
                          <span className="line-clamp-2 text-[12px] font-semibold leading-tight text-text-primary">{p.nombre}</span>
                          <span className="flex items-baseline justify-between gap-2">
                            <span className="text-[13px] font-bold text-text-primary">{money(p.precioVenta ?? 0)}</span>
                            {hay !== null && (
                              <span className={`shrink-0 text-[11px] font-semibold ${agotado ? "text-error-text" : bajo ? "text-warning-text" : "text-text-tertiary"}`}>
                                {agotado ? "Sin stock" : `${num(hay)} disp.`}
                              </span>
                            )}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* ── Carrito ── */}
          <aside className="flex max-h-[50%] w-full shrink-0 flex-col border-t border-border-subtle bg-surface md:max-h-none md:w-[372px] md:border-l md:border-t-0">
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">

              {puedeCotizar ? (
                <div className="grid shrink-0 grid-cols-2 gap-1 rounded-lg bg-surface-2 p-1">
                  {([["venta", "Venta", "shopping-cart"], ["cotizacion", "Cotización", "file-text"]] as const).map(([m, label, icon]) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => { setModoDoc(m); setVenta(null); setCotGuardada(null); }}
                      className={`flex h-8 items-center justify-center gap-1.5 rounded text-[13px] font-semibold transition-colors ${modoDoc === m ? "bg-brand font-bold text-white shadow-sm" : "text-text-secondary hover:bg-surface"}`}
                    >
                      <Icon name={icon} size={13} /> {label}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-2 rounded-md bg-brand-soft px-2.5 py-2 text-[12px] font-semibold text-brand">
                  <Icon name={cotizacionId ? "repeat" : servicioOs ? "wrench" : "clipboard-list"} size={13} />{" "}
                  {cotizacionId ? "Convirtiendo cotización a venta" : servicioOs ? `Cobrando la orden de taller ${servicioOs.numero}` : "Entregando pedido"}
                </div>
              )}

              <button
                type="button"
                onClick={() => setPickCliente(true)}
                className="flex h-[38px] shrink-0 items-center gap-2 rounded-md border border-border-subtle bg-canvas px-2.5 text-left transition-colors hover:border-border-strong"
              >
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${cliente.modo === "final" ? "bg-surface-2 text-text-tertiary" : "bg-brand-soft text-brand"}`}>
                  <Icon name={cliente.modo === "final" ? "user" : "user-check"} size={12} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  <span className="truncate text-[13px] font-semibold text-text-primary">{nombreCliente(cliente)}</span>
                  <span className="truncate text-[11px] text-text-tertiary">{detalleCliente(cliente)}</span>
                </span>
                <Icon name="chevron-right" size={14} className="shrink-0 text-text-tertiary" />
              </button>

              {modoDoc === "cotizacion" && (
                <div className="flex h-[38px] shrink-0 items-center gap-2 rounded-md border border-border-subtle bg-canvas px-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-text-tertiary">
                    <Icon name="calendar" size={12} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col leading-tight">
                    <span className="truncate text-[13px] font-semibold text-text-primary">Válida hasta el {validaHasta}</span>
                    <span className="truncate text-[11px] text-text-tertiary">No descuenta existencias</span>
                  </span>
                  <select
                    value={diasValidez}
                    onChange={(e) => setDiasValidez(e.target.value)}
                    aria-label="Días de validez"
                    className="h-7 shrink-0 rounded border border-border-default bg-surface px-1 text-[11px] font-semibold text-text-primary outline-none focus:border-border-focus"
                  >
                    {["8", "15", "30", "60"].map((d) => <option key={d} value={d}>{d} días</option>)}
                  </select>
                </div>
              )}

              <div className="flex shrink-0 items-baseline justify-between">
                <span className="text-[13px] font-bold text-text-primary">
                  {cart.length === 0 ? "Sin líneas" : `${num(cart.length)} ${cart.length === 1 ? "línea" : "líneas"} · ${num(itemsCarrito)} ítems`}
                </span>
                {cart.length > 0 && (
                  <button onClick={() => { limpiar(); setVenta(null); setCotGuardada(null); }} className="text-[13px] font-semibold text-text-tertiary hover:text-error-text">Vaciar</button>
                )}
              </div>

              {/* Zona que crece: líneas, avisos y el resultado del último cobro. */}
              <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
                {cart.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border-default p-6 text-center text-[13px] text-text-tertiary">
                    Toca un producto del catálogo o escanéalo para empezar.
                  </div>
                ) : (
                  cart.map((l, i) => {
                    // Disponible de ESTA línea: el saldo del producto menos lo
                    // que ya se llevan las otras líneas del mismo producto.
                    const hay = l.producto.esServicio ? undefined : stockCarrito[l.producto.id];
                    const otras = cart.reduce((a, o, j) => (j !== i && o.producto.id === l.producto.id ? a + (Number(o.cantidad) || 0) * factorDe(o) : a), 0);
                    const pide = (Number(l.cantidad) || 0) * factorDe(l);
                    const excede = hay !== undefined && modoDoc === "venta" && !servicioOs && pide + otras > hay;
                    return (
                      <div key={`${l.producto.id}-${l.udmId}`} className={`shrink-0 rounded-md border p-2 ${excede ? "border-error-text/40 bg-error-soft/50" : "border-border-subtle bg-canvas"}`}>
                        <div className="flex items-start gap-2">
                          <span className="min-w-0 flex-1 truncate pt-0.5 text-[13px] font-semibold text-text-primary">{l.producto.nombre}</span>
                          <span className="pt-0.5 text-[13px] font-bold text-text-primary">{money(Number(l.precio) * Number(l.cantidad))}</span>
                          <button onClick={() => delLinea(i)} aria-label="Quitar línea" className="-mr-0.5 -mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-2 hover:text-error-text">
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                        <div className="mt-2 flex items-center gap-1.5">
                          <button onClick={() => sumarCantidad(i, -1)} aria-label="Quitar uno" className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-border-default bg-surface text-text-primary hover:bg-surface-2">
                            <Icon name="minus" size={14} />
                          </button>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={l.cantidad}
                            onChange={(e) => setLinea(i, { cantidad: e.target.value })}
                            aria-label="Cantidad"
                            className={`h-7 w-10 shrink-0 rounded border bg-surface px-0.5 text-center text-[13px] font-bold outline-none ${excede ? "border-error-text text-error-text" : "border-border-default text-text-primary focus:border-border-focus"}`}
                          />
                          <button onClick={() => sumarCantidad(i, 1)} aria-label="Agregar uno" className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-border-default bg-surface text-text-primary hover:bg-surface-2">
                            <Icon name="plus" size={14} />
                          </button>
                          <select
                            value={l.udmId}
                            onChange={(e) => setLinea(i, { udmId: e.target.value })}
                            aria-label="Unidad de medida"
                            className="h-7 min-w-0 flex-1 rounded border border-border-default bg-surface px-1 text-[11px] text-text-primary outline-none focus:border-border-focus"
                          >
                            {(l.producto.udms ?? []).map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}{u.esBase ? "" : ` ×${u.factor}`}</option>)}
                          </select>
                          <span className="shrink-0 text-[12px] text-text-tertiary">$</span>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={l.precio}
                            onChange={(e) => setLinea(i, { precio: e.target.value })}
                            aria-label="Precio unitario"
                            className="h-7 w-[64px] shrink-0 rounded border border-border-default bg-surface px-1 text-right text-[12px] text-text-primary outline-none focus:border-border-focus"
                          />
                        </div>
                        {excede && (
                          <p className="mt-1 text-[11px] font-semibold text-error-text">Solo hay {num(Math.max(hay - otras, 0))} en {turno.caja.bodega.nombre}.</p>
                        )}
                        <TrazaLinea linea={l} bodegaId={turno.caja.bodega.id} onCambio={(cambio) => setLinea(i, cambio)} />
                      </div>
                    );
                  })
                )}

                {venta && (
                  <div className="shrink-0 rounded-lg border border-success-text/30 bg-success-soft p-3 text-[13px] text-success-text">
                    <div className="flex items-center gap-2 text-[14px] font-bold"><Icon name="check" size={16} /> Venta registrada · {venta.estado}</div>
                    <div className="mt-1.5 flex flex-col gap-0.5">
                      {venta.documentoFiscal && <div>Factura <strong>{venta.documentoFiscal.prefijo}-{venta.documentoFiscal.numero}</strong> · DIAN {venta.documentoFiscal.estado}</div>}
                      <div>Total cobrado <strong>{money(venta.total)}</strong> (IVA {money(venta.impuestoTotal)})</div>
                    </div>
                    <button onClick={() => setFacturaVer(venta.id)} className="mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-success-text/15 px-3 text-[13px] font-bold text-success-text hover:bg-success-text/25">
                      <Icon name="receipt" size={14} /> Ver / imprimir factura
                    </button>
                  </div>
                )}

                {cotGuardada && (
                  <div className="shrink-0 rounded-lg border border-brand/30 bg-brand-soft p-3 text-[13px] text-brand">
                    <div className="flex items-center gap-2 text-[14px] font-bold"><Icon name="file-text" size={16} /> Cotización {cotGuardada.numero} guardada</div>
                    <div className="mt-1">Válida hasta {new Date(cotGuardada.validaHasta).toLocaleDateString("es-CO")}. En Ventas › Cotizaciones puedes convertirla.</div>
                  </div>
                )}

                {faltantes.length > 0 && (
                  <div className="flex shrink-0 items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text">
                    <Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" />
                    <div className="flex flex-col gap-0.5">
                      <span className="font-semibold">No hay existencias para cobrar esta venta</span>
                      {faltantes.map((f) => (
                        <span key={f.nombre}>{f.nombre}: pides {num(f.pide)} {f.udm} y en {turno.caja.bodega.nombre} hay {num(f.hay)}.</span>
                      ))}
                      <span className="opacity-80">Ajusta la cantidad, hazlo un traslado desde otra sede o quítalo del carrito.</span>
                    </div>
                  </div>
                )}

                {seriesFaltantes.length > 0 && (
                  <div className="flex shrink-0 items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-warning-text">
                    <Icon name="alert-triangle" size={15} className="mt-0.5 shrink-0" />
                    <span>Marca las series de {seriesFaltantes.map((l) => l.producto.nombre).join(", ")}: cada unidad se entrega con su número.</span>
                  </div>
                )}
              </div>

              <div className="flex shrink-0 flex-col gap-1.5 border-t border-border-subtle pt-3">
                <div className="flex items-center justify-between text-[13px]"><span className="text-text-secondary">Subtotal</span><span className="font-semibold text-text-primary">{money(subtotal)}</span></div>
                <div className="flex items-center justify-between text-[13px]"><span className="text-text-secondary">IVA (est.)</span><span className="font-semibold text-text-primary">{money(iva)}</span></div>
                <div className="mt-1 flex items-baseline justify-between">
                  <span className="text-[14px] font-bold text-text-primary">Total</span>
                  <span className="text-[20px] font-extrabold tracking-tight text-brand">{money(total)}</span>
                </div>
              </div>

              <button
                onClick={abrirCheckout}
                disabled={cart.length === 0 || seriesFaltantes.length > 0 || faltantes.length > 0}
                className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-md bg-brand text-[14px] font-bold text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Icon name={modoDoc === "venta" ? "banknote" : "file-text"} size={15} />
                {modoDoc === "venta" ? "Cobrar" : "Guardar cotización"}
                {modoDoc === "venta" && <span className="rounded bg-white/20 px-1.5 py-0.5 text-[11px] font-bold">F12</span>}
              </button>
            </div>
          </aside>
        </div>
      </div>
    </>
  );
}

/**
 * Cierre de la venta o la cotización.
 *
 * El cliente y la validez YA vienen decididos desde el panel del POS (ver
 * `ClientePickerModal`), así que aquí solo queda lo que no se puede resolver
 * antes de cerrar el carrito: cómo paga y la confirmación. De ahí que la venta
 * sean dos pasos —Pago → Confirmar— y la cotización uno solo.
 */
function CheckoutModal({
  turno, modoDoc, cart, cotizacionId, pedidoId, ordenServicioId, cliente, diasValidez, onClose, onVenta, onCotizacion,
}: {
  turno: Turno; modoDoc: "venta" | "cotizacion"; cart: LineaPOS[];
  cotizacionId: string | null; pedidoId: string | null; ordenServicioId: string | null;
  cliente: ClienteElegido; diasValidez: string;
  onClose: () => void; onVenta: (v: VentaResult) => void; onCotizacion: (c: { numero: string; validaHasta: string }) => void;
}) {
  const { authFetch } = useAuth();
  const esVenta = modoDoc === "venta";
  const pasos = esVenta ? ["Pago", "Confirmar"] : ["Confirmar"];
  const [paso, setPaso] = useState(0);

  const [metodo, setMetodo] = useState("EFECTIVO");
  const [recibido, setRecibido] = useState("");
  const [esCredito, setEsCredito] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Precio de lista por perfil: con un cliente registrado con lista, se
  // re-cotiza el carrito contra /inventario/precios (índice de línea → precio).
  const [override, setOverride] = useState<Record<number, string>>({});
  // Una clave por checkout: identifica ESTE intento de cobro ante el backend.
  const idemKey = useRef(
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `pos-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );

  const registrado = cliente.modo === "registrado" ? cliente.cliente : null;
  // El crédito solo existe contra un tercero registrado: sin él no hay a quién
  // cobrarle después. Se fuerza aquí y no solo en el render, porque el cliente
  // se puede cambiar en el panel con el modal ya montado.
  const credito = esCredito && !!registrado;

  useEffect(() => {
    const listaId = registrado?.listaPrecioId ?? null;
    if (!listaId) { setOverride({}); return; }
    let cancel = false;
    void authFetch("/inventario/precios", { method: "POST", body: JSON.stringify({ listaId, items: cart.map((l) => ({ productoId: l.producto.id, udmId: l.udmId })) }) })
      .then((r) => (r.ok ? (r.json() as Promise<Array<{ productoId: string; udmId: string; precio: string }>>) : []))
      .then((precios) => {
        if (cancel) return;
        const map: Record<number, string> = {};
        cart.forEach((l, i) => { const p = precios.find((x) => x.productoId === l.producto.id && x.udmId === l.udmId); if (p) map[i] = p.precio; });
        setOverride(map);
      })
      .catch(() => { if (!cancel) setOverride({}); });
    return () => { cancel = true; };
  }, [registrado, cart, authFetch]);

  const precioLinea = (l: LineaPOS, i: number) => (override[i] != null ? Number(override[i]) : Number(l.precio));
  const subtotal = cart.reduce((a, l, i) => a + precioLinea(l, i) * Number(l.cantidad), 0);
  const iva = cart.reduce((a, l, i) => a + precioLinea(l, i) * Number(l.cantidad) * ivaTarifa(l.producto.clasificacionIva), 0);
  const total = subtotal + iva;
  const listaAplicada = Object.keys(override).length > 0;

  const cambio = esVenta && metodo === "EFECTIVO" && !credito && Number(recibido) > 0 ? Number(recibido) - total : 0;

  async function confirmar() {
    setBusy(true); setErr("");
    try {
      if (esVenta) {
        const body: Record<string, unknown> = {
          bodegaId: turno.caja.bodega.id,
          turnoCajaId: turno.id,
          lineas: cart.map((l, i) => ({
            productoId: l.producto.id, udmId: l.udmId, cantidad: Number(l.cantidad), precioUnitario: precioLinea(l, i),
            // Trazabilidad: solo viaja si el producto la maneja. Sin lote, el
            // backend elige por FEFO; sin series, rechaza la venta (y por eso
            // el botón de confirmar se bloquea antes de llegar aquí).
            ...(l.producto.manejaLote && l.loteId ? { loteId: l.loteId } : {}),
            ...(l.producto.manejaSerie && l.serieIds?.length ? { serieIds: l.serieIds } : {}),
          })),
        };
        if (cotizacionId) body.cotizacionId = cotizacionId;
        if (pedidoId) body.pedidoId = pedidoId;
        if (ordenServicioId) body.ordenServicioId = ordenServicioId;
        if (cliente.modo === "registrado") body.terceroId = cliente.cliente.id;
        if (cliente.modo === "ocasional") {
          body.adquirenteOcasional = {
            tipoDocumento: cliente.datos.tipoDocumento,
            documento: cliente.datos.documento,
            nombre: cliente.datos.nombre,
            ...(cliente.datos.email ? { email: cliente.datos.email } : {}),
          };
        }
        if (credito) body.esCredito = true; else body.pagos = [{ metodo, monto: total }];
        // Idempotencia: si el cajero da doble clic o la red se cae y el navegador
        // reintenta, el backend devuelve la MISMA venta en vez de cobrar y
        // descontar stock dos veces. La clave dura lo que dure este checkout.
        const res = await authFetch("/ventas", {
          method: "POST",
          headers: { "Idempotency-Key": idemKey.current },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(await mensajeError(res));
        onVenta((await res.json()) as VentaResult);
      } else {
        const body: Record<string, unknown> = {
          diasValidez: Number(diasValidez) || 15,
          lineas: cart.map((l, i) => ({ productoId: l.producto.id, udmId: l.udmId, cantidad: Number(l.cantidad), precioUnitario: precioLinea(l, i) })),
        };
        if (cliente.modo === "registrado") body.terceroId = cliente.cliente.id;
        const res = await authFetch("/cotizaciones", { method: "POST", body: JSON.stringify(body) });
        if (!res.ok) throw new Error(await mensajeError(res));
        onCotizacion((await res.json()) as { numero: string; validaHasta: string });
      }
    } catch (e) {
      setErr((e as Error).message.replace(/^\{.*"message":"?/, "").replace(/["}].*$/, "") || "No se pudo completar.");
    } finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-border-subtle px-4 py-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-bold text-text-primary">{esVenta ? "Cobrar" : "Guardar cotización"}</h3>
            <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
          </div>
          {/* Con un solo paso el indicador sobra: sería un «1 de 1». */}
          {pasos.length > 1 && (
            <div className="mt-2.5 flex items-center gap-1.5">
              {pasos.map((s, i) => (
                <div key={s} className="flex flex-1 items-center gap-1.5">
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${i < paso ? "bg-success-text text-white" : i === paso ? "bg-brand text-white" : "bg-surface-2 text-text-tertiary"}`}>{i < paso ? "✓" : i + 1}</span>
                  <span className={`text-[12px] font-semibold ${i === paso ? "text-text-primary" : "text-text-tertiary"}`}>{s}</span>
                  {i < pasos.length - 1 && <span className="h-px flex-1 bg-border-subtle" />}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-auto p-4">
          {/* Paso Pago (solo venta) */}
          {esVenta && paso === 0 && (
            <div className="flex flex-col gap-3">
              {registrado && (
                <label className="flex items-center gap-2 text-[14px] text-text-secondary">
                  <input type="checkbox" checked={esCredito} onChange={(e) => setEsCredito(e.target.checked)} className="h-4 w-4 rounded border-border-default" /> Venta a crédito (cuenta por cobrar)
                </label>
              )}
              {!credito && (
                <>
                  <div>
                    <label className={LABEL}>Método de pago</label>
                    <div className="grid grid-cols-2 gap-2">
                      {METODOS_PAGO.map((m) => (
                        <button key={m.v} type="button" onClick={() => setMetodo(m.v)} className={`rounded-lg border px-3 py-2 text-[13px] font-semibold transition-colors ${metodo === m.v ? "border-brand bg-brand-soft text-brand" : "border-border-default text-text-secondary hover:bg-surface-2"}`}>{m.label}</button>
                      ))}
                    </div>
                  </div>
                  {metodo === "EFECTIVO" && (
                    <div>
                      <label className={LABEL}>Efectivo recibido (para el cambio)</label>
                      <input type="number" min="0" step="any" value={recibido} onChange={(e) => setRecibido(e.target.value)} placeholder={String(Math.round(total))} className={FIELD} />
                      {cambio > 0 && <p className="mt-1 text-[14px] font-bold text-success-text">Cambio: {money(cambio)}</p>}
                    </div>
                  )}
                </>
              )}
              {credito && <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-warning-text">El saldo quedará como cuenta por cobrar de {registrado?.nombre}.</p>}
            </div>
          )}

          {/* Paso Confirmar */}
          {paso === pasos.length - 1 && (
            <div className="flex flex-col gap-2 text-[14px]">
              <div className="flex justify-between gap-3"><span className="text-text-secondary">Cliente</span><span className="truncate font-semibold text-text-primary">{nombreCliente(cliente)}</span></div>
              {esVenta ? (
                <div className="flex justify-between"><span className="text-text-secondary">Pago</span><span className="font-semibold text-text-primary">{credito ? "Crédito" : (METODOS_PAGO.find((m) => m.v === metodo)?.label ?? metodo)}</span></div>
              ) : (
                <div className="flex justify-between"><span className="text-text-secondary">Validez</span><span className="font-semibold text-text-primary">{diasValidez} días</span></div>
              )}
              <div className="flex justify-between"><span className="text-text-secondary">Ítems</span><span className="font-semibold text-text-primary">{num(cart.reduce((a, l) => a + Number(l.cantidad), 0))}</span></div>
              {listaAplicada && <div className="flex items-center gap-1.5 rounded-lg bg-brand-soft px-2.5 py-1.5 text-[12px] font-semibold text-brand"><Icon name="list-tree" size={13} /> Precios de lista {registrado?.listaPrecio?.nombre ?? ""} aplicados</div>}
              <div className="flex justify-between border-t border-border-subtle pt-2"><span className="text-text-secondary">Subtotal</span><span className="font-semibold text-text-primary">{money(subtotal)}</span></div>
              <div className="flex justify-between"><span className="text-text-secondary">IVA (est.)</span><span className="font-semibold text-text-primary">{money(iva)}</span></div>
              <div className="flex justify-between text-[17px]"><span className="font-bold text-text-primary">Total</span><span className="font-bold text-brand">{money(total)}</span></div>
              {esVenta && cambio > 0 && <div className="flex justify-between"><span className="text-text-secondary">Cambio</span><span className="font-semibold text-success-text">{money(cambio)}</span></div>}
            </div>
          )}

          {err && <div className="mt-3 flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text"><Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {err}</div>}
        </div>

        {/* Footer navegación */}
        <div className="flex items-center justify-between gap-2 border-t border-border-subtle px-4 py-3">
          <button onClick={() => (paso === 0 ? onClose() : setPaso((p) => p - 1))} className="rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">{paso === 0 ? "Cancelar" : "Atrás"}</button>
          {paso < pasos.length - 1 ? (
            <button onClick={() => { setErr(""); setPaso((p) => Math.min(p + 1, pasos.length - 1)); }} className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover">Siguiente <Icon name="arrow-right" size={14} /></button>
          ) : (
            <button onClick={() => void confirmar()} disabled={busy} className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} {esVenta ? (credito ? "Facturar a crédito" : "Confirmar cobro") : "Guardar cotización"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const CAJA_TERMINAL_KEY = "ferreteria_caja_terminal";

/**
 * Estado del turno del usuario y cómo abrirlo. Lo comparten el Panel y el POS.
 *
 * La apertura dejó de ser una PANTALLA para volverse una franja: quien llega a
 * vender no debería toparse antes con un formulario a página completa, y el
 * cajero abre su caja desde el mismo tablero donde ya está mirando el día.
 */
function useTurnoCaja() {
  const api = useApi();
  const { authFetch } = useAuth();
  const [turno, setTurno] = useState<Turno | null | undefined>(undefined); // undefined = cargando
  const [asignada, setAsignada] = useState<MiCaja | null | undefined>(undefined);
  const [cajas, setCajas] = useState<Caja[]>([]);
  const [abriendo, setAbriendo] = useState(false);
  const [err, setErr] = useState("");

  const cargar = useCallback(async () => {
    try {
      const res = await authFetch("/cajas/turno-actual");
      const txt = await res.text();
      setTurno(txt ? (JSON.parse(txt) as Turno) : null);
    } catch { setTurno(null); }
  }, [authFetch]);

  useEffect(() => { void cargar(); }, [cargar]);

  // Qué caja le toca. Con caja asignada no hay nada que elegir; si no, se
  // recuerda la de esta terminal como hacía la pantalla anterior.
  useEffect(() => {
    (async () => {
      try {
        const res = await authFetch("/cajas/asignada");
        const txt = await res.text();
        const mine = txt ? (JSON.parse(txt) as MiCaja) : null;
        setAsignada(mine);
        if (!mine) setCajas(await api<Caja[]>("/cajas"));
      } catch { setAsignada(null); }
    })();
  }, [api, authFetch]);

  /** Caja que se abriría de un clic, o null si de verdad hay que elegir. */
  const recordada = typeof window !== "undefined" ? window.localStorage.getItem(CAJA_TERMINAL_KEY) : null;
  const libres = cajas.filter((c) => !c.turnoAbierto);
  const candidata: { id: string; nombre: string; fondoBase: string | number; bodega: SedeBodega } | null =
    asignada
      ? asignada
      : libres.find((c) => c.id === recordada) ?? (libres.length === 1 ? libres[0]! : null);

  const abrir = useCallback(async (cajaId: string) => {
    setAbriendo(true); setErr("");
    try {
      // El cajero NO envía el fondo: lo define la caja (administración).
      const res = await authFetch("/cajas/turnos/abrir", { method: "POST", body: JSON.stringify({ cajaId }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      const t = (await res.json()) as Turno;
      if (typeof window !== "undefined") window.localStorage.setItem(CAJA_TERMINAL_KEY, cajaId);
      setTurno(t);
    } catch (e) {
      setErr(mensajeDeError(e, "No se pudo abrir la caja."));
    } finally { setAbriendo(false); }
  }, [authFetch]);

  return {
    turno, cajas: libres, asignada, candidata, abriendo, err,
    cargando: turno === undefined || asignada === undefined,
    abrir,
    cerrar: () => setTurno(null),
  };
}

/**
 * Franja de estado de la caja: abierta o sin abrir, con quién la abrió, desde
 * cuándo y con qué base — y el botón para abrirla, ahí mismo.
 *
 * Con caja asignada (o una sola libre) abrir es UN CLIC sin formulario: la base
 * la pone la caja, no el cajero. El desplegable solo aparece cuando de verdad
 * hay varias donde elegir.
 */
/*
  La franja y el botón del encabezado del Panel viven en sitios distintos del
  DOM pero son el MISMO estado: con dos instancias del hook se pedirían los
  datos dos veces y, peor, al abrir desde el botón la franja seguiría diciendo
  «sin abrir» hasta recargar. Por eso el estado sube a un contexto.
*/
type CtxCaja = ReturnType<typeof useTurnoCaja>;
const TurnoCajaCtx = createContext<CtxCaja | null>(null);

export function TurnoCajaProvider({ children }: { children: React.ReactNode }) {
  const valor = useTurnoCaja();
  return <TurnoCajaCtx.Provider value={valor}>{children}</TurnoCajaCtx.Provider>;
}

/**
 * Estado de la caja, SIEMPRE el del proveedor.
 *
 * Antes caía a una instancia propia cuando no había proveedor, y eso permitía
 * dos estados desconectados en la misma pantalla: en el POS, la franja abría la
 * caja en SU instancia y el POS —que tenía la suya— seguía creyendo que no
 * había turno, así que la franja decía «Caja abierta» y el punto de venta no
 * aparecía hasta recargar. Ahora falta el proveedor = error de programación, no
 * un fallo silencioso en el mostrador.
 */
function useCajaCompartida(): CtxCaja {
  const ctx = useContext(TurnoCajaCtx);
  if (!ctx) throw new Error("Falta <TurnoCajaProvider> por encima de este componente");
  return ctx;
}

/**
 * Botón de acción de la caja para el encabezado del Panel: abre la caja cuando
 * está cerrada y lleva a vender cuando ya está abierta. Sustituye al «Nueva
 * venta» fijo, que invitaba a un sitio donde sin turno no se podía hacer nada.
 */
export function AccionCaja() {
  const { turno, cajas, candidata, abriendo, cargando, abrir } = useCajaCompartida();
  if (cargando) return <div className="h-[42px] w-[150px] animate-pulse rounded-lg bg-surface-2" />;

  if (turno) {
    return (
      <Link href="/pos" className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover">
        <Icon name="shopping-cart" size={16} /> Ir a vender
      </Link>
    );
  }
  // Sin caja decidida no hay botón: la franja de abajo explica dónde se elige,
  // que es una vez y en Administración, no cada mañana aquí.
  if (!candidata) return null;
  return (
    <button
      onClick={() => void abrir(candidata.id)}
      disabled={abriendo}
      className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50"
    >
      <Icon name={abriendo ? "loader" : "wallet"} size={16} className={abriendo ? "animate-spin" : ""} />
      {abriendo ? "Abriendo…" : "Abrir caja"}
    </button>
  );
}

function FranjaCaja({ compacta = false, sinBoton = false }: { compacta?: boolean; sinBoton?: boolean }) {
  const { turno, cajas, candidata, abriendo, err, cargando, abrir } = useCajaCompartida();

  if (cargando) {
    return <div className="h-[68px] animate-pulse rounded-xl border border-border-subtle bg-surface-2" />;
  }

  const abierta = !!turno;
  const tono = abierta
    ? { punto: "bg-success", caja: "border-border-subtle bg-success-soft", icono: "text-success-text" }
    : { punto: "bg-warning", caja: "border-border-subtle bg-brand-soft", icono: "text-brand" };


  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${tono.caja}`}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface">
          <Icon name={abierta ? "key-round" : "lock"} size={16} className={tono.icono} />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[14px] font-bold text-text-primary">
            <span className={`h-2 w-2 rounded-full ${tono.punto}`} />
            {abierta ? "Caja abierta" : "Caja sin abrir"}
          </div>
          <div className="text-[13px] text-text-secondary">
            {abierta ? (
              <>
                <strong className="text-text-primary">{turno!.caja.nombre}</strong> · {turno!.caja.bodega.nombre}
                {" · "}desde las {new Date(turno!.abiertoEn).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" })}
                {" "}con base <strong className="text-text-primary">{money(turno!.fondoInicial)}</strong>.
              </>
            ) : candidata ? (
              <>
                <strong className="text-text-primary">{candidata.nombre}</strong> · {candidata.bodega.nombre}
                {" · "}abrirá con base <strong className="text-text-primary">{money(candidata.fondoBase)}</strong>.
              </>
            ) : cajas.length ? (
              /*
                Aquí NO se ofrece un desplegable a propósito. Qué caja usa cada
                terminal es una decisión de configuración, no algo que el cajero
                deba resolver cada mañana con el cliente enfrente: o el usuario
                tiene caja asignada, o se marca la de esta terminal desde
                Administración › Cajas.
              */
              <>
                Esta terminal todavía no tiene caja. Se elige una vez en{" "}
                <Link href="/configuracion/cajas" className="font-semibold text-brand hover:underline">
                  Administración › Cajas
                </Link>
                , o pide que te asignen la tuya.
              </>
            ) : (
              <>No hay ninguna caja libre: todas tienen un turno abierto.</>
            )}
          </div>
          {err && <div className="mt-1 text-[13px] font-medium text-error-text">{err}</div>}
        </div>
      </div>

      {/* En el Panel la acción vive en el encabezado; aquí no se repite. */}
      <div className={`flex items-center gap-2 ${sinBoton ? "hidden" : ""}`}>
        {!abierta && candidata && (
          <button
            onClick={() => candidata && void abrir(candidata.id)}
            disabled={abriendo || !candidata}
            className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50"
          >
            <Icon name={abriendo ? "loader" : "wallet"} size={15} className={abriendo ? "animate-spin" : ""} />
            {abriendo ? "Abriendo…" : "Abrir caja"}
          </button>
        )}
        {abierta && !compacta && (
          <Link href="/pos" className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover">
            <Icon name="shopping-cart" size={15} /> Ir a vender
          </Link>
        )}
      </div>
    </div>
  );
}

/** La franja, para el tablero. Se exporta porque el Panel vive en otro archivo. */
export function EstadoCajaPanel() {
  // Sin botón: en el Panel la acción vive en el encabezado (`AccionCaja`).
  return <FranjaCaja sinBoton />;
}

/** POS: sin turno abierto no se vende, pero ya no hay pantalla intermedia. */
function POSView({ pathname }: { pathname: string }) {
  return (
    <TurnoCajaProvider>
      <POSConTurno pathname={pathname} />
    </TurnoCajaProvider>
  );
}

/** El POS ya dentro del proveedor: comparte estado con su propia franja. */
function POSConTurno({ pathname }: { pathname: string }) {
  const { turno, cargando, cerrar } = useCajaCompartida();

  if (cargando) return (<><PageHead pathname={pathname} /><Loading /></>);
  if (!turno) {
    return (
      <>
        <PageHead pathname={pathname} />
        <div className="flex flex-col gap-3">
          <FranjaCaja compacta />
          <p className="text-[13px] text-text-tertiary">
            Para vender hace falta un turno abierto: así cada venta queda ligada a una caja y a un cajero,
            que es de donde sale el arqueo. Ábrela aquí o desde el <Link href="/" className="font-semibold text-brand hover:underline">Panel</Link>.
          </p>
        </div>
      </>
    );
  }
  return <POSVenta turno={turno} onCerrar={cerrar} />;
}

/** Caja asignada al usuario. La terminal recuerda la suya en localStorage. */
type MiCaja = { id: string; nombre: string; fondoBase: string | number; activa: boolean; bodega: SedeBodega; ocupada: boolean };

/* Aquí vivían `AbrirCajaPanel` (tarjeta) y `AbrirTurnoView` (pantalla completa
   que se cruzaba delante del POS). Las dos se retiraron: abrir la caja es ahora
   `FranjaCaja`, la misma en el Panel, en el POS y en Cajas › Apertura. */

/** Cierre con arqueo ciego: el cajero cuenta el efectivo sin ver el teórico. */
function CerrarTurnoModal({ turno, onClose, onCerrado }: { turno: Turno; onClose: () => void; onCerrado: () => void }) {
  const { authFetch } = useAuth();
  const [contado, setContado] = useState("");
  const [resumen, setResumen] = useState<{
    totalTeorico: string; totalContado: string; diferencia: string; ventasEfectivo: string;
    sangrias: string; fondoInicial: string; recaudoCartera?: string; devoluciones?: string;
  } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function cerrar(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const res = await authFetch(`/cajas/turnos/${turno.id}/cerrar`, { method: "POST", body: JSON.stringify({ totalContado: Number(contado) || 0 }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      const d = await res.json();
      setResumen(d.resumen);
    } catch (e2) {
      setErr((e2 as Error).message.replace(/^\{.*"message":"?/, "").replace(/["}].*$/, "") || "No se pudo cerrar el turno.");
    } finally { setBusy(false); }
  }

  const dif = resumen ? Number(resumen.diferencia) : 0;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="w-full max-w-sm rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary"><Icon name="lock" size={15} className="text-brand" /> Cerrar turno · {turno.caja.nombre}</h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={16} /></button>
        </div>
        {!resumen ? (
          <form onSubmit={cerrar} className="flex flex-col gap-4 p-4">
            <p className="text-[13px] text-text-secondary">Arqueo ciego: cuenta el efectivo en la caja e ingrésalo. El sistema calcula la diferencia contra el teórico.</p>
            <div>
              <label className={LABEL}>Efectivo contado</label>
              <input className={FIELD} type="number" min="0" step="any" value={contado} onChange={(e) => setContado(e.target.value)} placeholder="0" autoFocus />
            </div>
            {err && <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text"><Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {err}</div>}
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="lock" size={15} />} Cerrar turno
            </button>
          </form>
        ) : (
          <div className="flex flex-col gap-3 p-4">
            <div className="flex flex-col gap-1.5 text-[14px]">
              <div className="flex justify-between"><span className="text-text-secondary">Fondo inicial</span><span className="font-semibold text-text-primary">{money(resumen.fondoInicial)}</span></div>
              <div className="flex justify-between"><span className="text-text-secondary">Ventas en efectivo</span><span className="font-semibold text-text-primary">{money(resumen.ventasEfectivo)}</span></div>
              {Number(resumen.recaudoCartera ?? 0) > 0 && (
                <div className="flex justify-between"><span className="text-text-secondary">Cartera cobrada</span><span className="font-semibold text-text-primary">{money(resumen.recaudoCartera!)}</span></div>
              )}
              <div className="flex justify-between"><span className="text-text-secondary">Sangrías</span><span className="font-semibold text-text-primary">− {money(resumen.sangrias)}</span></div>
              {Number(resumen.devoluciones ?? 0) > 0 && (
                <div className="flex justify-between"><span className="text-text-secondary">Devoluciones pagadas</span><span className="font-semibold text-text-primary">− {money(resumen.devoluciones!)}</span></div>
              )}
              <div className="flex justify-between border-t border-border-subtle pt-1.5"><span className="text-text-secondary">Teórico</span><span className="font-semibold text-text-primary">{money(resumen.totalTeorico)}</span></div>
              <div className="flex justify-between"><span className="text-text-secondary">Contado</span><span className="font-semibold text-text-primary">{money(resumen.totalContado)}</span></div>
              <div className={`flex justify-between rounded-lg px-2 py-1.5 text-[14px] font-bold ${dif === 0 ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                <span>Diferencia</span><span>{dif > 0 ? "+" : ""}{money(resumen.diferencia)}</span>
              </div>
            </div>
            <button onClick={onCerrado} className="rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover">Listo</button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── vistas representativas (otros módulos) ───────────────────────── */

function SampleTag() {
  return <span className="rounded-full bg-info-soft px-2.5 py-1 text-[12px] font-semibold text-info-text">Datos de muestra</span>;
}

type SampleView = { kpis?: Array<{ icon: string; label: string; value: string; tone?: "brand" | "success" | "warning" | "accent" }>; card: string; icon: string; cols: Col[]; rows: Record<string, string>[] };

const SAMPLE: Record<string, SampleView> = {
  "/ventas/facturas": { kpis: [{ icon: "receipt", label: "Facturas hoy", value: "23", tone: "brand" }, { icon: "dollar-sign", label: "Total facturado", value: "$4.820.000", tone: "success" }, { icon: "file-spreadsheet", label: "Aceptadas DIAN", value: "21" }], card: "Facturas de venta", icon: "receipt", cols: [{ key: "num", label: "Documento" }, { key: "cliente", label: "Cliente" }, { key: "total", label: "Total", align: "right" }, { key: "dian", label: "DIAN", badge: true }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "FV-3021", cliente: "Construcciones Llano SAS", total: "$1.250.000", dian: "Aceptada", estado: "Pagada" }, { num: "FV-3020", cliente: "Mostrador", total: "$84.900", dian: "Aceptada", estado: "Pagada" }, { num: "FV-3019", cliente: "Ferreservicios Yopal", total: "$2.310.500", dian: "Pendiente", estado: "Crédito" }] },
  "/ventas/cotizaciones": { card: "Cotizaciones", icon: "file-text", cols: [{ key: "num", label: "N°" }, { key: "cliente", label: "Cliente" }, { key: "total", label: "Total", align: "right" }, { key: "vence", label: "Válida hasta" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "COT-0188", cliente: "Alcaldía de Aguazul", total: "$8.450.000", vence: "10/07/2026", estado: "Pendiente" }, { num: "COT-0187", cliente: "Juan Pérez", total: "$320.000", vence: "05/07/2026", estado: "Aprobada" }] },
  "/ventas/devoluciones": { card: "Devoluciones y notas crédito", icon: "repeat", cols: [{ key: "num", label: "Nota crédito" }, { key: "factura", label: "Factura ref." }, { key: "cliente", label: "Cliente" }, { key: "total", label: "Valor", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "NC-0044", factura: "FV-3001", cliente: "Construcciones Llano SAS", total: "$150.000", estado: "Aceptada" }, { num: "NC-0043", factura: "FV-2980", cliente: "Mostrador", total: "$26.900", estado: "Aceptada" }] },
  "/ventas/pedidos": { card: "Pedidos / encargos", icon: "clipboard-list", cols: [{ key: "num", label: "Pedido" }, { key: "cliente", label: "Cliente" }, { key: "items", label: "Ítems", align: "right" }, { key: "entrega", label: "Entrega" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "PED-0210", cliente: "Obras Civiles del Casanare", items: "12", entrega: "30/06/2026", estado: "Pendiente" }, { num: "PED-0209", cliente: "Maria Gómez", items: "2", entrega: "28/06/2026", estado: "Entregado" }] },
  "/clientes": { kpis: [{ icon: "contact", label: "Terceros", value: "318" }, { icon: "users", label: "Clientes activos", value: "204", tone: "success" }, { icon: "truck", label: "Proveedores", value: "57", tone: "accent" }], card: "Terceros (clientes y proveedores)", icon: "contact", cols: [{ key: "nombre", label: "Nombre / Razón social" }, { key: "nit", label: "NIT / CC" }, { key: "tipo", label: "Tipo" }, { key: "tel", label: "Teléfono" }, { key: "estado", label: "Estado", badge: true }], rows: [{ nombre: "Construcciones Llano SAS", nit: "900.123.456-7", tipo: "Cliente", tel: "320 555 1212", estado: "Activo" }, { nombre: "Distribuidora Ferretera Andina", nit: "830.456.789-1", tipo: "Proveedor", tel: "601 444 8899", estado: "Activo" }, { nombre: "Juan Pérez", nit: "74.123.456", tipo: "Cliente", tel: "311 222 3344", estado: "Activo" }] },
  "/clientes/precios": { card: "Listas de precios", icon: "list-tree", cols: [{ key: "lista", label: "Lista" }, { key: "perfil", label: "Perfil" }, { key: "margen", label: "Margen prom.", align: "right" }, { key: "productos", label: "Productos", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ lista: "General", perfil: "Mostrador", margen: "+38%", productos: "1.240", estado: "Activa" }, { lista: "Mayorista", perfil: "Distribuidores", margen: "+18%", productos: "1.240", estado: "Activa" }, { lista: "Contratista", perfil: "Obra", margen: "+24%", productos: "980", estado: "Activa" }] },
  "/clientes/cartera": { kpis: [{ icon: "hand-coins", label: "Cartera total", value: "$27.300.000", tone: "warning" }, { icon: "alert-triangle", label: "En mora", value: "$6.150.000", tone: "warning" }, { icon: "users", label: "Clientes con saldo", value: "41" }], card: "Cartera por antigüedad (aging)", icon: "hand-coins", cols: [{ key: "cliente", label: "Cliente" }, { key: "corriente", label: "Corriente", align: "right" }, { key: "d30", label: "1-30", align: "right" }, { key: "d60", label: "31-60", align: "right" }, { key: "d90", label: "+60", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ cliente: "Construcciones Llano SAS", corriente: "$1.200.000", d30: "$800.000", d60: "$0", d90: "$0", estado: "Al día" }, { cliente: "Obras Civiles del Casanare", corriente: "$0", d30: "$0", d60: "$1.500.000", d90: "$2.300.000", estado: "Mora" }] },
  "/clientes/recibos": { card: "Recibos de caja / abonos", icon: "banknote", cols: [{ key: "num", label: "Recibo" }, { key: "cliente", label: "Cliente" }, { key: "metodo", label: "Método" }, { key: "valor", label: "Valor", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "RC-0901", cliente: "Construcciones Llano SAS", metodo: "Transferencia", valor: "$800.000", estado: "Aplicado" }, { num: "RC-0900", cliente: "Juan Pérez", metodo: "Efectivo", valor: "$120.000", estado: "Aplicado" }] },
  "/compras/ordenes": { kpis: [{ icon: "clipboard-list", label: "OC abiertas", value: "9", tone: "warning" }, { icon: "dollar-sign", label: "En tránsito", value: "$18.400.000" }, { icon: "truck", label: "Proveedores", value: "57", tone: "accent" }], card: "Órdenes de compra", icon: "clipboard-list", cols: [{ key: "num", label: "OC" }, { key: "prov", label: "Proveedor" }, { key: "total", label: "Total", align: "right" }, { key: "fecha", label: "Fecha" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "OC-0312", prov: "Distribuidora Ferretera Andina", total: "$9.800.000", fecha: "24/06/2026", estado: "Parcial" }, { num: "OC-0311", prov: "Cementos del Llano", total: "$5.600.000", fecha: "22/06/2026", estado: "Recibida" }, { num: "OC-0310", prov: "Importadora Eléctrica", total: "$3.000.000", fecha: "20/06/2026", estado: "Abierta" }] },
  "/compras/recepciones": { card: "Recepciones de mercancía", icon: "package-check", cols: [{ key: "num", label: "Recepción" }, { key: "oc", label: "OC ref." }, { key: "prov", label: "Proveedor" }, { key: "items", label: "Ítems", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "REC-0455", oc: "OC-0312", prov: "Distribuidora Ferretera Andina", items: "6 / 10", estado: "Parcial" }, { num: "REC-0454", oc: "OC-0311", prov: "Cementos del Llano", items: "4 / 4", estado: "Recibida" }] },
  "/compras/cxp": { kpis: [{ icon: "hand-coins", label: "CxP total", value: "$22.900.000", tone: "warning" }, { icon: "calendar", label: "Vence esta semana", value: "$7.100.000", tone: "warning" }], card: "Cuentas por pagar", icon: "hand-coins", cols: [{ key: "prov", label: "Proveedor" }, { key: "doc", label: "Documento" }, { key: "vence", label: "Vence" }, { key: "saldo", label: "Saldo", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ prov: "Distribuidora Ferretera Andina", doc: "FC-8841", vence: "30/06/2026", saldo: "$9.800.000", estado: "Pendiente" }, { prov: "Cementos del Llano", doc: "FC-8840", vence: "28/06/2026", saldo: "$5.600.000", estado: "Pendiente" }] },
  "/compras/proveedores": { card: "Proveedores", icon: "truck", cols: [{ key: "nombre", label: "Proveedor" }, { key: "nit", label: "NIT" }, { key: "ciudad", label: "Ciudad" }, { key: "tel", label: "Teléfono" }, { key: "estado", label: "Estado", badge: true }], rows: [{ nombre: "Distribuidora Ferretera Andina", nit: "830.456.789-1", ciudad: "Bogotá", tel: "601 444 8899", estado: "Activo" }, { nombre: "Cementos del Llano", nit: "891.234.567-0", ciudad: "Yopal", tel: "8 635 1100", estado: "Activo" }] },
  "/compras/documento-soporte": { card: "Documento soporte DIAN", icon: "file-text", cols: [{ key: "num", label: "DS" }, { key: "prov", label: "Proveedor (no obligado)" }, { key: "valor", label: "Valor", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "DS-0078", prov: "Transportes López", valor: "$450.000", estado: "Aceptado" }, { num: "DS-0077", prov: "Servicios Varios JM", valor: "$180.000", estado: "Aceptado" }] },
  "/cajas": { kpis: [{ icon: "wallet", label: "Cajas abiertas", value: "2", tone: "success" }, { icon: "dollar-sign", label: "Efectivo en caja", value: "$1.840.000" }, { icon: "banknote", label: "Base inicial", value: "$400.000", tone: "accent" }], card: "Turnos de caja", icon: "wallet", cols: [{ key: "caja", label: "Caja" }, { key: "cajero", label: "Cajero" }, { key: "apertura", label: "Apertura" }, { key: "base", label: "Base", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ caja: "Caja 1 · Yopal", cajero: "Laura M.", apertura: "07:58", base: "$200.000", estado: "Abierta" }, { caja: "Caja 2 · Yopal", cajero: "Andrés R.", apertura: "08:02", base: "$200.000", estado: "Abierta" }, { caja: "Caja 1 · Villanueva", cajero: "Sofía P.", apertura: "—", base: "$0", estado: "Cerrada" }] },
  "/cajas/sangrias": { card: "Sangrías (salidas de efectivo)", icon: "dollar-sign", cols: [{ key: "hora", label: "Hora" }, { key: "caja", label: "Caja" }, { key: "motivo", label: "Motivo" }, { key: "valor", label: "Valor", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ hora: "11:20", caja: "Caja 1", motivo: "Consignación banco", valor: "$1.000.000", estado: "Aprobada" }, { hora: "09:45", caja: "Caja 2", motivo: "Pago domicilio", valor: "$50.000", estado: "Aprobada" }] },
  "/cajas/arqueo": { card: "Arqueo ciego de caja", icon: "calculator", cols: [{ key: "caja", label: "Caja" }, { key: "cajero", label: "Cajero" }, { key: "contado", label: "Contado", align: "right" }, { key: "dif", label: "Diferencia", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ caja: "Caja 1", cajero: "Laura M.", contado: "$1.838.000", dif: "−$2.000", estado: "Pendiente" }, { caja: "Caja 2", cajero: "Andrés R.", contado: "$2.010.000", dif: "$0", estado: "OK" }] },
  "/logistica": { kpis: [{ icon: "truck", label: "Despachos hoy", value: "11", tone: "brand" }, { icon: "map-pin", label: "En ruta", value: "4", tone: "warning" }, { icon: "check", label: "Entregados", value: "7", tone: "success" }], card: "Despachos", icon: "truck", cols: [{ key: "num", label: "Despacho" }, { key: "cliente", label: "Cliente" }, { key: "destino", label: "Destino" }, { key: "vehiculo", label: "Vehículo" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "DSP-0501", cliente: "Obras Civiles del Casanare", destino: "Aguazul", vehiculo: "Camión NHR", estado: "En ruta" }, { num: "DSP-0500", cliente: "Construcciones Llano SAS", destino: "Yopal centro", vehiculo: "Moto carro", estado: "Entregado" }] },
  "/logistica/rutas": { card: "Hojas de ruta", icon: "map-pin", cols: [{ key: "ruta", label: "Ruta" }, { key: "paradas", label: "Paradas", align: "right" }, { key: "cond", label: "Conductor" }, { key: "km", label: "Km", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ ruta: "RUT-088 · Yopal-Aguazul", paradas: "5", cond: "Pedro G.", km: "62", estado: "En ruta" }, { ruta: "RUT-087 · Urbano Yopal", paradas: "9", cond: "Luis T.", km: "24", estado: "Entregado" }] },
  "/logistica/fletes": { card: "Liquidación de fletes", icon: "dollar-sign", cols: [{ key: "ruta", label: "Ruta" }, { key: "base", label: "Cálculo" }, { key: "valor", label: "Flete", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ ruta: "RUT-088", base: "Por distancia (62 km)", valor: "$95.000", estado: "Liquidado" }, { ruta: "RUT-087", base: "Por volumen", valor: "$48.000", estado: "Pendiente" }] },
  "/facturacion": { kpis: [{ icon: "file-spreadsheet", label: "Emitidos hoy", value: "24", tone: "brand" }, { icon: "check", label: "Aceptados DIAN", value: "22", tone: "success" }, { icon: "shield-alert", label: "En contingencia", value: "1", tone: "warning" }], card: "Documentos electrónicos DIAN", icon: "file-spreadsheet", cols: [{ key: "num", label: "Documento" }, { key: "tipo", label: "Tipo" }, { key: "cufe", label: "CUFE" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "FV-3021", tipo: "Factura", cufe: "a1b2…f9", estado: "Aceptada" }, { num: "NC-0044", tipo: "Nota crédito", cufe: "c3d4…e7", estado: "Aceptada" }, { num: "FV-3018", tipo: "Factura", cufe: "—", estado: "Contingencia" }] },
  "/facturacion/resoluciones": { card: "Resoluciones de numeración", icon: "scroll-text", cols: [{ key: "res", label: "Resolución" }, { key: "prefijo", label: "Prefijo" }, { key: "rango", label: "Rango" }, { key: "consumo", label: "Consumido", align: "right" }, { key: "estado", label: "Estado", badge: true }], rows: [{ res: "18764000001234", prefijo: "FV", rango: "1 – 5000", consumo: "3021", estado: "Activa" }, { res: "18764000001100", prefijo: "NC", rango: "1 – 1000", consumo: "44", estado: "Activa" }] },
  "/facturacion/contingencia": { card: "Modo contingencia", icon: "shield-alert", cols: [{ key: "num", label: "Documento" }, { key: "fecha", label: "Fecha" }, { key: "motivo", label: "Motivo" }, { key: "estado", label: "Estado", badge: true }], rows: [{ num: "FV-3018", fecha: "27/06 14:32", motivo: "Sin conexión DIAN", estado: "Pendiente" }] },
  "/empleados": { kpis: [{ icon: "users", label: "Empleados", value: "28", tone: "brand" }, { icon: "check", label: "Presentes hoy", value: "25", tone: "success" }, { icon: "briefcase", label: "Sucursales", value: "3", tone: "accent" }], card: "Empleados", icon: "users", cols: [{ key: "nombre", label: "Nombre" }, { key: "cargo", label: "Cargo" }, { key: "sede", label: "Sede" }, { key: "ingreso", label: "Ingreso" }, { key: "estado", label: "Estado", badge: true }], rows: [{ nombre: "Laura Martínez", cargo: "Cajera", sede: "Yopal", ingreso: "02/2024", estado: "Activo" }, { nombre: "Andrés Rodríguez", cargo: "Jefe de bodega", sede: "Yopal", ingreso: "08/2023", estado: "Activo" }, { nombre: "Sofía Patiño", cargo: "Vendedora", sede: "Villanueva", ingreso: "01/2025", estado: "Activo" }] },
  "/reportes": { kpis: [{ icon: "trending-up", label: "Ventas mes", value: "$142.500.000", tone: "success" }, { icon: "boxes", label: "Rotación inv.", value: "4.2x", tone: "accent" }, { icon: "hand-coins", label: "Cartera", value: "$27.300.000", tone: "warning" }], card: "Reportes disponibles", icon: "bar-chart-3", cols: [{ key: "rep", label: "Reporte" }, { key: "periodo", label: "Periodo" }, { key: "formato", label: "Formato" }, { key: "estado", label: "Estado", badge: true }], rows: [{ rep: "Ventas por periodo", periodo: "Junio 2026", formato: "PDF / Excel", estado: "Disponible" }, { rep: "Rotación de inventario", periodo: "Junio 2026", formato: "Excel", estado: "Disponible" }, { rep: "Cartera (aging)", periodo: "Al corte", formato: "PDF", estado: "Disponible" }] },
  "/configuracion": { card: "Configuración de empresa", icon: "settings", cols: [{ key: "param", label: "Parámetro" }, { key: "valor", label: "Valor" }, { key: "estado", label: "Estado", badge: true }], rows: [{ param: "Razón social", valor: "Ferretería El Llano SAS", estado: "OK" }, { param: "NIT", valor: "901.234.567-8", estado: "OK" }, { param: "Resolución DIAN", valor: "18764000001234", estado: "Activa" }, { param: "Certificado DIAN", valor: "Vence 12/2026", estado: "Activo" }, { param: "Redondeo COP", valor: "$50", estado: "OK" }] },
  "/configuracion/usuarios": { card: "Usuarios y roles (RBAC)", icon: "user-cog", cols: [{ key: "user", label: "Usuario" }, { key: "rol", label: "Rol" }, { key: "ultimo", label: "Último ingreso" }, { key: "estado", label: "Estado", badge: true }], rows: [{ user: "admin@ferreteria.local", rol: "ADMIN", ultimo: "Hoy", estado: "Activo" }, { user: "cajero@ferreteria.local", rol: "Cajero", ultimo: "Hoy", estado: "Activo" }, { user: "bodega@ferreteria.local", rol: "Jefe bodega", ultimo: "Ayer", estado: "Activo" }] },
};

function SampleDataView({ pathname }: { pathname: string }) {
  const cfg = SAMPLE[activeNavHref(pathname)];
  // Fuera de una demo, jamás se pintan cifras inventadas: quien entre aquí ve
  // que la pantalla está en construcción, no un tablero que parece suyo.
  if (!cfg || !MOSTRAR_MUESTRAS) return <GenericView pathname={pathname} />;
  return (
    <>
      <PageHead pathname={pathname} actions={<SampleTag />} />
      {cfg.kpis && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {cfg.kpis.map((k) => <Stat key={k.label} {...k} />)}
        </section>
      )}
      <Card title={cfg.card} icon={cfg.icon}>
        <Table cols={cfg.cols} rows={cfg.rows} />
      </Card>
    </>
  );
}

function GenericView({ pathname }: { pathname: string }) {
  return (
    <>
      <PageHead pathname={pathname} />
      <section className="flex items-start gap-3 rounded-xl border border-dashed border-border-default bg-surface/60 p-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-warning-soft text-warning-text"><Icon name="wrench" size={18} /></span>
        <div>
          <p className="text-[14px] font-semibold text-text-primary">Esta pantalla todavía no está disponible</p>
          <p className="mt-0.5 text-[13px] leading-relaxed text-text-tertiary">
            El módulo se entrega en una fase posterior. No hay datos que mostrar aquí:
            lo que veas en otras pantallas del sistema sí es información real.
          </p>
        </div>
      </section>
    </>
  );
}

/* ───────────────────────── módulos en vivo (gestión) ───────────────────────── */

function useFetch<T>(path: string, dep = 0): { data: T | null; err: boolean } {
  const api = useApi();
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let ok = true;
    setData(null); setErr(false);
    api<T>(path).then((d) => ok && setData(d)).catch(() => ok && setErr(true));
    return () => { ok = false; };
  }, [api, path, dep]);
  return { data, err };
}

const inpCls = "w-full rounded-lg border border-border-default bg-canvas px-3 py-2.5 text-[14px] text-text-primary outline-none focus:border-border-focus";
const lblCls = "mb-1.5 block text-[13px] font-semibold text-text-secondary";

type Tercero = { id: string; tipoDocumento: string; documento: string; dv: string | null; nombre: string; esCliente: boolean; esProveedor: boolean; telefono: string | null; ciudad: string | null; limiteCredito: string | number; saldoCartera: string | number; agenteRetenedor: boolean; listaPrecio: { nombre: string } | null };

function TercerosView({ pathname, rol }: { pathname: string; rol?: "cliente" | "proveedor" }) {
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<Tercero[]>(`/gestion/terceros${rol ? `?rol=${rol}` : ""}`, reload);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ tipoDocumento: "NIT", documento: "", dv: "", nombre: "", telefono: "", ciudad: "", rol: rol ?? "cliente", agenteRetenedor: false });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.nombre || !form.documento) { setMsg({ ok: false, text: "Nombre y documento son obligatorios." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/gestion/terceros", {
        method: "POST",
        body: JSON.stringify({ tipoDocumento: form.tipoDocumento, documento: form.documento, dv: form.dv || undefined, nombre: form.nombre, telefono: form.telefono || undefined, ciudad: form.ciudad || undefined, esCliente: form.rol === "cliente", esProveedor: form.rol === "proveedor", agenteRetenedor: form.agenteRetenedor }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `${form.nombre} creado.` });
      setForm({ tipoDocumento: "NIT", documento: "", dv: "", nombre: "", telefono: "", ciudad: "", rol: rol ?? "cliente", agenteRetenedor: false });
      setReload((r) => r + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo crear: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  /**
   * Marca o desmarca al tercero como agente de retención. Va aquí, en la fila,
   * porque el dato se descubre tarde: el cliente ya existe y llega el día en
   * que su pago viene con la retención aplicada.
   */
  async function alternarRetenedor(t: Tercero) {
    setMsg(null);
    try {
      const res = await authFetch(`/gestion/terceros/${t.id}`, {
        method: "PATCH",
        body: JSON.stringify({ agenteRetenedor: !t.agenteRetenedor }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({
        ok: true,
        text: t.agenteRetenedor
          ? `A ${t.nombre} se le vuelve a cobrar la factura completa.`
          : `A ${t.nombre} se le cobrará el neto: las retenciones activas se aplican desde la próxima venta.`,
      });
      setReload((r) => r + 1);
    } catch (e) {
      setMsg({ ok: false, text: mensajeDeError(e, "No se pudo cambiar la marca de retención") });
    }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nuevo tercero"}
        </button>
      } />
      {msg && !open && (
        <div className={`flex items-center gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={msg.ok ? "check" : "alert-circle"} size={15} /> {msg.text}
        </div>
      )}
      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Nuevo tercero" icon="contact">
          <form onSubmit={submit} className="grid grid-cols-1 gap-3 p-2 sm:grid-cols-2 lg:grid-cols-3">
            <div><label className={lblCls}>Tipo doc.</label><select className={inpCls} value={form.tipoDocumento} onChange={(e) => setForm({ ...form, tipoDocumento: e.target.value })}><option>NIT</option><option>CC</option><option>CE</option><option>PASAPORTE</option></select></div>
            <div><label className={lblCls}>Documento</label><input className={inpCls} value={form.documento} onChange={(e) => setForm({ ...form, documento: e.target.value })} /></div>
            <div><label className={lblCls}>DV</label><input className={inpCls} value={form.dv} onChange={(e) => setForm({ ...form, dv: e.target.value })} placeholder="(NIT)" /></div>
            <div className="sm:col-span-2"><label className={lblCls}>Nombre / Razón social</label><input className={inpCls} value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} /></div>
            <div><label className={lblCls}>Rol</label><select className={inpCls} value={form.rol} onChange={(e) => setForm({ ...form, rol: e.target.value as "cliente" | "proveedor" })}><option value="cliente">Cliente</option><option value="proveedor">Proveedor</option></select></div>
            <div><label className={lblCls}>Teléfono</label><input className={inpCls} value={form.telefono} onChange={(e) => setForm({ ...form, telefono: e.target.value })} /></div>
            <div><label className={lblCls}>Ciudad</label><input className={inpCls} value={form.ciudad} onChange={(e) => setForm({ ...form, ciudad: e.target.value })} /></div>
            <label className="flex items-start gap-2 sm:col-span-2 lg:col-span-3">
              <input type="checkbox" className="mt-0.5" checked={form.agenteRetenedor} onChange={(e) => setForm({ ...form, agenteRetenedor: e.target.checked })} />
              <span className="text-[13px] text-text-secondary">
                <strong>Nos practica retenciones</strong> al pagarnos (empresas, entidades, grandes
                contribuyentes). Sus facturas se cobran por el neto según los conceptos activos en
                Administración › Retenciones.
              </span>
            </label>
            <div className="flex items-end">
              <button type="submit" disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
                {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Guardar
              </button>
            </div>
            {msg && <div className={`sm:col-span-2 lg:col-span-3 flex items-center gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} /> {msg.text}</div>}
          </form>
        </SheetCard>
      )}
      {err && <ErrorBox />}
      <Card title={rol === "proveedor" ? "Proveedores" : "Terceros"} icon={rol === "proveedor" ? "truck" : "contact"} right={data ? <span className="text-[12px] text-text-tertiary">{num(data.length)} registros</span> : undefined}>
        {!data ? <Loading /> : (
          <Table
            cols={[{ key: "nombre", label: "Nombre" }, { key: "doc", label: "Documento" }, { key: "tipo", label: "Tipo", badge: true }, { key: "tel", label: "Teléfono" }, { key: "ciudad", label: "Ciudad" }, { key: "lista", label: "Lista precios" }, { key: "credito", label: "Cupo", align: "right" }, { key: "retiene", label: "Retenciones" }]}
            rows={data.map((t) => ({
              nombre: <span className="font-semibold text-text-primary">{t.nombre}</span>,
              doc: `${t.tipoDocumento} ${t.documento}${t.dv ? `-${t.dv}` : ""}`,
              tipo: t.esCliente && t.esProveedor ? "Ambos" : t.esProveedor ? "Proveedor" : "Cliente",
              tel: t.telefono ?? "—",
              ciudad: t.ciudad ?? "—",
              lista: t.listaPrecio?.nombre ?? "—",
              credito: Number(t.limiteCredito) > 0 ? money(t.limiteCredito) : "—",
              retiene: (
                <BotonAccion
                  onClick={() => alternarRetenedor(t)}
                  title={t.agenteRetenedor
                    ? "Sus facturas se cobran por el neto. Clic para dejar de retenerle."
                    : "Hoy se le cobra la factura completa. Clic si este cliente nos retiene."}
                  className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${t.agenteRetenedor ? "bg-success-soft text-success-text" : "bg-surface-2 text-text-tertiary hover:bg-surface-3"}`}
                >
                  {t.agenteRetenedor ? "Sí retiene" : "No retiene"}
                </BotonAccion>
              ),
            }))}
          />
        )}
      </Card>
    </>
  );
}

type Empleado = { id: string; documento: string; nombre: string; cargo: string | null; telefono: string | null; activo: boolean; fechaIngreso: string | null };

function EmpleadosView({ pathname }: { pathname: string }) {
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<Empleado[]>("/gestion/empleados", reload);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ documento: "", nombre: "", cargo: "", telefono: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.nombre || !form.documento) { setMsg({ ok: false, text: "Nombre y documento obligatorios." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/gestion/empleados", { method: "POST", body: JSON.stringify({ documento: form.documento, nombre: form.nombre, cargo: form.cargo || undefined, telefono: form.telefono || undefined }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `${form.nombre} agregado.` });
      setForm({ documento: "", nombre: "", cargo: "", telefono: "" });
      setReload((r) => r + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo crear: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nuevo empleado"}
        </button>
      } />
      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Nuevo empleado" icon="users">
          <form onSubmit={submit} className="grid grid-cols-1 gap-3 p-2 sm:grid-cols-2 lg:grid-cols-4">
            <div><label className={lblCls}>Documento</label><input className={inpCls} value={form.documento} onChange={(e) => setForm({ ...form, documento: e.target.value })} /></div>
            <div><label className={lblCls}>Nombre</label><input className={inpCls} value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} /></div>
            <div><label className={lblCls}>Cargo</label><input className={inpCls} value={form.cargo} onChange={(e) => setForm({ ...form, cargo: e.target.value })} /></div>
            <div><label className={lblCls}>Teléfono</label><input className={inpCls} value={form.telefono} onChange={(e) => setForm({ ...form, telefono: e.target.value })} /></div>
            <div className="flex items-end sm:col-span-2 lg:col-span-4">
              <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
                {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Guardar
              </button>
              {msg && <span className={`ml-3 text-[13px] ${msg.ok ? "text-success-text" : "text-error-text"}`}>{msg.text}</span>}
            </div>
          </form>
        </SheetCard>
      )}
      {err && <ErrorBox />}
      <Card title="Empleados" icon="users" right={data ? <span className="text-[12px] text-text-tertiary">{num(data.length)} registros</span> : undefined}>
        {!data ? <Loading /> : (
          <Table
            cols={[{ key: "nombre", label: "Nombre" }, { key: "doc", label: "Documento" }, { key: "cargo", label: "Cargo" }, { key: "tel", label: "Teléfono" }, { key: "ingreso", label: "Ingreso" }, { key: "estado", label: "Estado", badge: true }]}
            rows={data.map((e) => ({
              nombre: <span className="font-semibold text-text-primary">{e.nombre}</span>,
              doc: e.documento,
              cargo: e.cargo ?? "—",
              tel: e.telefono ?? "—",
              ingreso: e.fechaIngreso ? new Date(e.fechaIngreso).toLocaleDateString("es-CO") : "—",
              estado: e.activo ? "Activo" : "Inactivo",
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── ventas: facturas emitidas ─────────────────────────
 *
 * La pantalla es maestro-detalle a propósito. Antes cada «Ver» abría un modal
 * que tapaba la lista, y revisar cinco facturas seguidas —lo normal cuando se
 * cuadra el día o se cobra cartera— era abrir y cerrar cinco veces. Aquí la
 * factura seleccionada se despliega al lado y la lista no se pierde. El modal
 * sigue existiendo para lo que sí necesita el documento entero: imprimir.
 */

type FacturaFila = {
  id: string;
  estado: string;
  total: string | number;
  creadoEn: string;
  tercero: { nombre: string; documento: string } | null;
  pagos: { metodo: string; monto: string | number }[];
  documentoFiscal: {
    estado: string; tipo: string; cufe: string | null;
    prefijo: string | null; numero: number | null;
    transmitidoEn: string | null; mensajeError: string | null;
  } | null;
  cxc: { saldo: string | number; fechaVencimiento: string; estado: string } | null;
};

type Periodo = "hoy" | "7d" | "mes" | "rango";

/** Tope que devuelve el backend por período. Debe coincidir con `gestion.service`. */
const TOPE_FACTURAS = 500;

/** `Date` → `2026-08-27` en hora LOCAL: con `toISOString` el día se corre en Colombia. */
function isoLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function rangoPeriodo(p: Periodo, custom: { desde: string; hasta: string }): { desde: string; hasta: string } {
  if (p === "rango") return custom;
  const hoy = new Date();
  const hasta = isoLocal(hoy);
  if (p === "hoy") return { desde: hasta, hasta };
  if (p === "7d") return { desde: isoLocal(new Date(hoy.getTime() - 6 * 86_400_000)), hasta };
  return { desde: isoLocal(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta };
}

/** Número visible: el fiscal cuando ya está numerada, si no uno provisional. */
function numeroFactura(f: Pick<FacturaFila, "id" | "documentoFiscal">): string {
  const d = f.documentoFiscal;
  return d && d.numero != null ? `${d.prefijo ?? ""}${d.numero}` : `FV-${f.id.slice(-5).toUpperCase()}`;
}

/**
 * Estado ante la DIAN, en cristiano. Hasta ahora esto solo se veía en
 * /facturacion; en la lista de ventas es justo lo que hay que mirar antes de
 * anular nada, porque una factura ya aceptada NO se anula: se corrige con nota
 * crédito.
 */
const DIAN_ESTADOS: Record<string, { texto: string; punto: string }> = {
  ACEPTADO: { texto: "Aceptada", punto: "bg-success" },
  TRANSMITIDO: { texto: "Transmitida", punto: "bg-info" },
  PENDIENTE_TRANSMISION: { texto: "Por transmitir", punto: "bg-text-tertiary" },
  CONTINGENCIA: { texto: "Contingencia", punto: "bg-warning" },
  RECHAZADO: { texto: "Rechazada", punto: "bg-error" },
  BORRADOR: { texto: "Borrador", punto: "bg-text-tertiary" },
  ANULADO: { texto: "Anulada", punto: "bg-error" },
};
const dianDe = (f: FacturaFila) =>
  DIAN_ESTADOS[f.documentoFiscal?.estado ?? ""] ?? { texto: "Sin documento", punto: "bg-text-tertiary" };

const ESTADOS_FACTURA: Record<string, { texto: string; clase: string }> = {
  PAGADA: { texto: "Pagada", clase: "bg-success-soft text-success-text" },
  CREDITO: { texto: "Crédito", clase: "bg-warning-soft text-warning-text" },
  PARCIAL: { texto: "Parcial", clase: "bg-warning-soft text-warning-text" },
  ANULADA: { texto: "Anulada", clase: "bg-error-soft text-error-text" },
};
const estadoDe = (e: string) => ESTADOS_FACTURA[e] ?? { texto: e, clase: "bg-surface-2 text-text-secondary" };

const METODO_LABEL: Record<string, string> = {
  EFECTIVO: "Efectivo", TRANSFERENCIA: "Transferencia", DATAFONO: "Datáfono",
  CREDITO: "Crédito", CHEQUE: "Cheque", OTRO: "Otro",
};
const metodosDe = (f: FacturaFila) =>
  f.pagos.map((p) => METODO_LABEL[p.metodo] ?? p.metodo).join(" + ") || "—";

const horaCo = (iso: string) => new Date(iso).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" });

/** Una factura solo se puede anular mientras la DIAN no la haya aceptado. */
const esAnulable = (f: FacturaFila) => f.estado !== "ANULADA" && f.documentoFiscal?.estado !== "ACEPTADO";

function FiltroSelect({ label, value, onChange, opciones, todos = "Todos" }: {
  label: string; value: string; onChange: (v: string) => void; opciones: { v: string; label: string }[]; todos?: string;
}) {
  return (
    <label className={`flex h-9 shrink-0 items-center gap-1.5 rounded-lg border pl-3 pr-1 text-[14px] transition-colors ${value ? "border-brand bg-brand-soft/40" : "border-border-default bg-surface"}`}>
      <span className="text-text-secondary">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="max-w-[140px] cursor-pointer bg-transparent py-1 text-[14px] font-semibold text-text-primary outline-none"
      >
        <option value="">{todos}</option>
        {opciones.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
      </select>
    </label>
  );
}

function SelectorPeriodo({ periodo, setPeriodo, custom, setCustom }: {
  periodo: Periodo; setPeriodo: (p: Periodo) => void;
  custom: { desde: string; hasta: string }; setCustom: (c: { desde: string; hasta: string }) => void;
}) {
  const tab = (p: Periodo, contenido: React.ReactNode) => (
    <button
      key={p}
      onClick={() => setPeriodo(p)}
      className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-semibold transition-colors ${
        periodo === p ? "bg-text-primary text-text-inverse" : "text-text-secondary hover:bg-surface-2"
      }`}
    >
      {contenido}
    </button>
  );
  const fecha = "h-9 rounded-lg border border-border-default bg-surface px-2 text-[13px] text-text-primary outline-none focus:border-border-focus";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-0.5 rounded-lg border border-border-default bg-surface p-0.5">
        {tab("hoy", "Hoy")}
        {tab("7d", "7 días")}
        {tab("mes", "Mes")}
        {tab("rango", <><Icon name="calendar" size={14} /> Rango</>)}
      </div>
      {periodo === "rango" && (
        <div className="flex items-center gap-1.5">
          <input type="date" value={custom.desde} max={custom.hasta || undefined}
            onChange={(e) => setCustom({ ...custom, desde: e.target.value })} className={fecha} />
          <span className="text-[13px] text-text-tertiary">a</span>
          <input type="date" value={custom.hasta} min={custom.desde || undefined}
            onChange={(e) => setCustom({ ...custom, hasta: e.target.value })} className={fecha} />
        </div>
      )}
    </div>
  );
}

function Metrica({ label, value, tone }: { label: string; value: string; tone?: "warning" | "error" }) {
  const color = tone === "warning" ? "text-warning-text" : tone === "error" ? "text-error-text" : "text-text-primary";
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[12px] text-text-tertiary">{label}</span>
      <span className={`text-[17px] font-bold tracking-tight tabular-nums ${color}`}>{value}</span>
    </div>
  );
}

function FacturasVentaView({ pathname }: { pathname: string }) {
  const { authFetch, can } = useAuth();
  const [reload, setReload] = useState(0);
  const [periodo, setPeriodo] = useState<Periodo>("hoy");
  const [custom, setCustom] = useState(() => rangoPeriodo("mes", { desde: "", hasta: "" }));
  const [q, setQ] = useState("");
  const [fEstado, setFEstado] = useState("");
  const [fDian, setFDian] = useState("");
  const [fMetodo, setFMetodo] = useState("");
  const [pagina, setPagina] = useState(1);
  const [porPagina, setPorPagina] = useState(25);
  const [sel, setSel] = useState<string | null>(null);
  const [verId, setVerId] = useState<string | null>(null);
  const [anulando, setAnulando] = useState<FacturaFila | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; text: string } | null>(null);
  const [hoyTexto, setHoyTexto] = useState("");

  // Se formatea tras montar: el servidor puede tener otra zona horaria que el
  // navegador y React marcaría el desajuste al hidratar.
  useEffect(() => {
    setHoyTexto(new Date().toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  }, []);

  // El período se resuelve en el servidor y no aquí: filtrar en el cliente
  // filtraría solo la última página de facturas, no el período que se pidió.
  const ruta = useMemo(() => {
    const r = rangoPeriodo(periodo, custom);
    const qs = new URLSearchParams({ limite: String(TOPE_FACTURAS) });
    if (r.desde) qs.set("desde", r.desde);
    if (r.hasta) qs.set("hasta", r.hasta);
    return `/gestion/facturas?${qs.toString()}`;
  }, [periodo, custom]);

  const { data, err } = useFetch<FacturaFila[]>(ruta, reload);

  const filtradas = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (data ?? []).filter((f) => {
      if (fEstado && f.estado !== fEstado) return false;
      if (fDian && (f.documentoFiscal?.estado ?? "") !== fDian) return false;
      if (fMetodo && !f.pagos.some((p) => p.metodo === fMetodo)) return false;
      if (!t) return true;
      return (
        numeroFactura(f).toLowerCase().includes(t) ||
        (f.tercero?.nombre ?? "mostrador").toLowerCase().includes(t) ||
        (f.tercero?.documento ?? "").toLowerCase().includes(t) ||
        (f.documentoFiscal?.cufe ?? "").toLowerCase().includes(t)
      );
    });
  }, [data, q, fEstado, fDian, fMetodo]);

  // Cambiar de filtro y quedarse en la página 7 deja la tabla en blanco.
  useEffect(() => { setPagina(1); }, [q, fEstado, fDian, fMetodo, ruta, porPagina]);

  const metricas = useMemo(() => {
    const vivas = filtradas.filter((f) => f.estado !== "ANULADA");
    return {
      facturado: vivas.reduce((a, f) => a + Number(f.total), 0),
      documentos: filtradas.length,
      // Con `total` en vez de `saldo` se contaría de más lo que el cliente ya abonó.
      porCobrar: vivas.reduce((a, f) => a + Number(f.cxc?.saldo ?? 0), 0),
      sinDian: vivas.filter((f) => f.documentoFiscal?.estado !== "ACEPTADO").length,
    };
  }, [filtradas]);

  const paginas = Math.max(1, Math.ceil(filtradas.length / porPagina));
  const visibles = useMemo(
    () => filtradas.slice((pagina - 1) * porPagina, pagina * porPagina),
    [filtradas, pagina, porPagina],
  );
  const seleccionada = filtradas.find((f) => f.id === sel) ?? null;
  const filaActiva = seleccionada ? visibles.findIndex((f) => f.id === seleccionada.id) : -1;

  async function anular(f: FacturaFila, motivo: string) {
    setAviso(null);
    try {
      const res = await authFetch(`/ventas/${f.id}/anular`, { method: "POST", body: JSON.stringify({ motivo }) });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message ?? "No se pudo anular");
      setAviso({ ok: true, text: `Factura ${numeroFactura(f)} anulada: se devolvió el stock y se revirtió la cartera.` });
      setReload((r) => r + 1);
    } catch (e) {
      setAviso({ ok: false, text: String((e as Error).message) });
    } finally { setAnulando(null); }
  }

  function exportar() {
    const r = rangoPeriodo(periodo, custom);
    descargarArchivo(
      `facturas-${r.desde || "todas"}${r.hasta && r.hasta !== r.desde ? `-a-${r.hasta}` : ""}.csv`,
      aCsv(
        ["Factura", "Fecha", "Cliente", "NIT / CC", "Pago", "DIAN", "CUFE", "Total", "Saldo", "Estado"],
        filtradas.map((f) => [
          numeroFactura(f),
          new Date(f.creadoEn).toLocaleString("es-CO"),
          f.tercero?.nombre ?? "Mostrador",
          f.tercero?.documento ?? "",
          metodosDe(f),
          dianDe(f).texto,
          f.documentoFiscal?.cufe ?? "",
          Number(f.total),
          Number(f.cxc?.saldo ?? 0),
          estadoDe(f.estado).texto,
        ]),
      ),
    );
  }

  // Con el período cortado los totales de la tira contarían solo lo que llegó.
  // Callarlo sería peor que no tenerlos: quien cuadra el mes se lo creería.
  const truncado = (data?.length ?? 0) >= TOPE_FACTURAS;

  const etiquetaPeriodo = periodo === "hoy" ? "hoy"
    : periodo === "7d" ? "en los últimos 7 días"
    : periodo === "mes" ? "en lo corrido del mes"
    : "en el período";

  return (
    <>
      {verId && <FacturaModal facturaId={verId} onClose={() => setVerId(null)} />}
      {anulando && (
        <AnularModal
          numero={numeroFactura(anulando)}
          onClose={() => setAnulando(null)}
          onConfirmar={(m) => void anular(anulando, m)}
        />
      )}

      <header className="flex flex-wrap items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
          <Icon name="receipt" size={22} />
        </span>
        <div className="flex flex-col">
          <h1 className="text-[22px] font-bold tracking-tight text-text-primary">Facturas de venta</h1>
          <span className="min-h-[18px] text-[13px] text-text-tertiary">{hoyTexto}</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <SelectorPeriodo periodo={periodo} setPeriodo={setPeriodo} custom={custom} setCustom={setCustom} />
          {can(PERM.POS_SELL) && (
            <Link href="/pos" className="flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-2 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover">
              <Icon name="plus" size={15} /> Nueva factura
            </Link>
          )}
        </div>
      </header>

      {err && <ErrorBox />}
      {aviso && (
        <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${aviso.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={aviso.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {aviso.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border-subtle bg-surface p-2">
        <label className="flex h-9 min-w-[240px] flex-1 items-center gap-2 rounded-lg border border-border-default bg-canvas px-3">
          <Icon name="search" size={15} className="shrink-0 text-text-tertiary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por número, cliente, NIT o CUFE…"
            className="w-full bg-transparent text-[14px] text-text-primary outline-none placeholder:text-text-tertiary"
          />
          {q && (
            <button onClick={() => setQ("")} aria-label="Limpiar búsqueda" className="shrink-0 text-text-tertiary hover:text-text-primary">
              <Icon name="x" size={14} />
            </button>
          )}
        </label>
        <FiltroSelect label="Estado" value={fEstado} onChange={setFEstado}
          opciones={Object.entries(ESTADOS_FACTURA).map(([v, e]) => ({ v, label: e.texto }))} />
        <FiltroSelect label="DIAN" value={fDian} onChange={setFDian} todos="Todas"
          opciones={Object.entries(DIAN_ESTADOS).map(([v, e]) => ({ v, label: e.texto }))} />
        <FiltroSelect label="Pago" value={fMetodo} onChange={setFMetodo}
          opciones={Object.entries(METODO_LABEL).map(([v, label]) => ({ v, label }))} />
        <button
          onClick={exportar}
          disabled={filtradas.length === 0}
          title="Descarga un CSV que Excel abre directo"
          className="flex h-9 items-center gap-1.5 rounded-lg px-3 text-[14px] font-semibold text-text-secondary transition-colors hover:bg-surface-2 disabled:opacity-40"
        >
          <Icon name="download" size={15} /> Exportar
        </button>
      </div>

      {truncado && (
        <div className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-text">
          <Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" />
          El período tiene más de {num(TOPE_FACTURAS)} facturas: se muestran las {num(TOPE_FACTURAS)} más recientes y las cifras de arriba solo cuentan esas. Acota el rango para verlo completo.
        </div>
      )}

      <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface">
          {/* La tira reemplaza a las tres tarjetas de KPI: mismas cifras, un tercio del alto. */}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border-subtle px-4 py-3">
            <Metrica label={`Facturado ${etiquetaPeriodo}`} value={money(metricas.facturado)} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="Documentos" value={num(metricas.documentos)} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="A crédito por cobrar" value={money(metricas.porCobrar)} tone="warning" />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="Sin aceptar en la DIAN" value={num(metricas.sinDian)} tone={metricas.sinDian > 0 ? "error" : undefined} />
          </div>

          {!data ? <Loading /> : (
            <Table
              cols={[
                { key: "num", label: "Factura" },
                { key: "cliente", label: "Cliente" },
                { key: "metodo", label: "Pago" },
                { key: "dian", label: "DIAN" },
                { key: "total", label: "Total", align: "right" },
                { key: "estado", label: "Estado", align: "right" },
              ]}
              activeRow={filaActiva >= 0 ? filaActiva : undefined}
              onRow={(_r, i) => setSel(visibles[i].id)}
              rows={visibles.map((f) => {
                const anulada = f.estado === "ANULADA";
                const dian = dianDe(f);
                const est = estadoDe(f.estado);
                return {
                  num: (
                    <span className={`flex flex-col leading-tight ${anulada ? "opacity-60" : ""}`}>
                      <span className={`font-semibold tabular-nums text-text-primary ${anulada ? "line-through" : ""}`}>{numeroFactura(f)}</span>
                      <span className="text-[12px] text-text-tertiary">{horaCo(f.creadoEn)}</span>
                    </span>
                  ),
                  cliente: <span className={anulada ? "opacity-60" : ""}>{f.tercero?.nombre ?? "Mostrador"}</span>,
                  metodo: <span className={anulada ? "opacity-60" : ""}>{metodosDe(f)}</span>,
                  dian: (
                    <span className="inline-flex items-center gap-2">
                      <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${dian.punto}`} />
                      {dian.texto}
                    </span>
                  ),
                  total: <span className={`font-semibold text-text-primary ${anulada ? "line-through opacity-60" : ""}`}>{money(f.total)}</span>,
                  estado: <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${est.clase}`}>{est.texto}</span>,
                };
              })}
            />
          )}

          {data && filtradas.length > 0 && (
            <div className="border-t border-border-subtle px-4 py-2.5">
              <Pagination
                meta={{ page: pagina, pageSize: porPagina, total: filtradas.length, pageCount: paginas }}
                onPage={setPagina}
                onPageSize={setPorPagina}
              />
            </div>
          )}
        </section>

        {seleccionada && (
          <PanelFactura
            fila={seleccionada}
            onCerrar={() => setSel(null)}
            onImprimir={() => setVerId(seleccionada.id)}
            onAnular={can(PERM.VENTAS_ANULAR) && esAnulable(seleccionada) ? () => setAnulando(seleccionada) : undefined}
          />
        )}
      </div>
    </>
  );
}

/**
 * Detalle de la factura seleccionada. Trae la MISMA representación que imprime
 * el modal (`/ventas/:id/representacion`), pero mostrada como resumen: qué se
 * vendió, cuánto falta por cobrar y en qué va el documento ante la DIAN.
 */
function PanelFactura({ fila, onCerrar, onImprimir, onAnular }: {
  fila: FacturaFila; onCerrar: () => void; onImprimir: () => void; onAnular?: () => void;
}) {
  const api = useApi();
  const [rep, setRep] = useState<Representacion | null | undefined>(undefined);
  const { envio, enviando, enviar } = useEnvioFactura(fila.id, rep);

  useEffect(() => {
    let vivo = true;
    setRep(undefined);
    api<Representacion>(`/ventas/${fila.id}/representacion`)
      .then((d) => vivo && setRep(d))
      .catch(() => vivo && setRep(null));
    return () => { vivo = false; };
  }, [api, fila.id]);

  const est = estadoDe(fila.estado);
  const dian = dianDe(fila);
  const saldo = Number(fila.cxc?.saldo ?? 0);
  const abonado = Number(fila.total) - saldo;
  const dias = fila.cxc
    ? Math.ceil((new Date(fila.cxc.fechaVencimiento).getTime() - Date.now()) / 86_400_000)
    : 0;
  const iconoBtn = "flex h-9 w-9 items-center justify-center rounded-lg border border-border-default transition-colors hover:bg-surface-2 disabled:opacity-50";

  return (
    <aside className="flex w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface xl:w-[388px] xl:sticky xl:top-0">
      <div className="flex items-start gap-2 border-b border-border-subtle px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-[16px] font-bold tracking-tight tabular-nums text-text-primary">{numeroFactura(fila)}</span>
            <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${est.clase}`}>{est.texto}</span>
          </div>
          <span className="truncate text-[13px] text-text-secondary">
            {fila.tercero?.nombre ?? "Consumidor final"}
            {fila.tercero?.documento ? ` · NIT ${fila.tercero.documento}` : ""}
          </span>
          <span className="text-[12px] text-text-tertiary">
            {new Date(fila.creadoEn).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" })} · {metodosDe(fila)}
          </span>
        </div>
        <button onClick={onCerrar} aria-label="Cerrar detalle" className="shrink-0 text-text-tertiary hover:text-text-primary">
          <Icon name="x" size={17} />
        </button>
      </div>

      <div className="flex flex-col gap-3.5 overflow-y-auto p-4">
        {rep === undefined ? <Loading /> : rep === null ? <ErrorBox msg="No se pudo cargar el detalle." /> : (
          <>
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-semibold uppercase tracking-wider text-text-tertiary">
                {rep.lineas.length} {rep.lineas.length === 1 ? "producto" : "productos"}
              </span>
              <div className="flex flex-col gap-1.5">
                {rep.lineas.map((l, i) => (
                  <div key={i} className="flex items-baseline gap-2.5">
                    <span className="min-w-0 flex-1 truncate text-[14px] text-text-primary" title={l.nombre}>{l.nombre}</span>
                    <span className="shrink-0 text-[13px] tabular-nums text-text-tertiary">{num(l.cantidad)}</span>
                    <span className="w-24 shrink-0 text-right text-[14px] tabular-nums text-text-secondary">{money(l.total)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="h-px bg-border-subtle" />

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline gap-2">
                <span className="flex-1 text-[14px] text-text-secondary">Subtotal</span>
                <span className="text-[14px] tabular-nums text-text-secondary">{money(rep.subtotal)}</span>
              </div>
              {Number(rep.descuentoTotal) > 0 && (
                <div className="flex items-baseline gap-2">
                  <span className="flex-1 text-[14px] text-text-secondary">Descuento</span>
                  <span className="text-[14px] tabular-nums text-text-secondary">−{money(rep.descuentoTotal)}</span>
                </div>
              )}
              <div className="flex items-baseline gap-2">
                <span className="flex-1 text-[14px] text-text-secondary">IVA</span>
                <span className="text-[14px] tabular-nums text-text-secondary">{money(rep.impuestoTotal)}</span>
              </div>
              <div className="flex items-baseline gap-2 pt-1">
                <span className="flex-1 text-[14px] font-semibold text-text-primary">Total</span>
                <span className="text-[19px] font-bold tracking-tight tabular-nums text-text-primary">{money(rep.total)}</span>
              </div>
              {/* Las retenciones van DEBAJO del total: no lo modifican, dicen
                  cuánto de ese total se lo queda el cliente para la DIAN. */}
              {rep.retenciones?.length > 0 && (
                <>
                  {rep.retenciones.map((r, i) => (
                    <div key={i} className="flex items-baseline gap-2">
                      <span className="flex-1 text-[13px] text-text-tertiary">
                        {r.nombre} ({(Number(r.tarifa) * 100).toFixed(2).replace(/\.?0+$/, "")} %)
                      </span>
                      <span className="text-[13px] tabular-nums text-text-tertiary">−{money(r.valor)}</span>
                    </div>
                  ))}
                  <div className="flex items-baseline gap-2 border-t border-border-subtle pt-1.5">
                    <span className="flex-1 text-[14px] font-semibold text-text-primary">Neto a pagar</span>
                    <span className="text-[15px] font-bold tabular-nums text-text-primary">{money(rep.netoAPagar)}</span>
                  </div>
                </>
              )}
            </div>

            {saldo > 0 && (
              <div className="flex flex-col gap-2 rounded-xl bg-warning-soft px-3 py-2.5">
                <div className="flex items-baseline gap-2">
                  <span className="flex-1 text-[13px] font-semibold text-warning-text">Saldo pendiente</span>
                  <span className="text-[15px] font-bold tabular-nums text-warning-text">{money(saldo)}</span>
                </div>
                {abonado > 0 && (
                  <div className="flex items-baseline gap-2">
                    <span className="flex-1 text-[12px] text-warning-text">Ya abonado</span>
                    <span className="text-[12px] tabular-nums text-warning-text">{money(abonado)}</span>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 border-t border-warning-text/20 pt-2">
                  <span className="flex-1 text-[12px] text-warning-text">
                    {dias < 0 ? `Vencida hace ${-dias} ${-dias === 1 ? "día" : "días"}` : dias === 0 ? "Vence hoy" : `Vence en ${dias} ${dias === 1 ? "día" : "días"}`}
                    {" · "}
                    {new Date(fila.cxc!.fechaVencimiento).toLocaleDateString("es-CO", { day: "2-digit", month: "long" })}
                  </span>
                  <Link href="/clientes/cartera" className="rounded-lg bg-surface px-2.5 py-1 text-[12px] font-semibold text-warning-text hover:opacity-80">
                    Registrar abono
                  </Link>
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2 rounded-xl border border-border-subtle px-3 py-2.5">
              <div className="flex items-center gap-2">
                <Icon name="file-spreadsheet" size={15} className="shrink-0 text-text-tertiary" />
                <span className="flex-1 text-[13px] font-semibold text-text-primary">Factura electrónica</span>
                <span className="inline-flex items-center gap-1.5 text-[13px] text-text-secondary">
                  <span className={`h-[7px] w-[7px] rounded-full ${dian.punto}`} /> {dian.texto}
                </span>
              </div>
              {fila.documentoFiscal?.cufe ? (
                <span className="break-all text-[12px] text-text-tertiary" title={fila.documentoFiscal.cufe}>
                  CUFE {fila.documentoFiscal.cufe.slice(0, 24)}…
                </span>
              ) : (
                <span className="text-[12px] text-text-tertiary">
                  Todavía sin CUFE. Mientras la DIAN no la acepte, la factura se puede anular; después solo se corrige con nota crédito.
                </span>
              )}
              {fila.documentoFiscal?.mensajeError && (
                <span className="text-[12px] text-error-text">{fila.documentoFiscal.mensajeError}</span>
              )}
              {rep.dian.qrUrl && (
                <a href={rep.dian.qrUrl} target="_blank" rel="noopener noreferrer" className="self-start text-[13px] font-semibold text-brand hover:underline">
                  Verificar en el catálogo de la DIAN
                </a>
              )}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-t border-border-subtle px-4 py-2.5">
        {envio && (
          <span className={`text-[12px] ${envio.tone === "ok" ? "font-semibold text-success-text" : "text-text-secondary"}`}>
            {envio.tone === "ok" ? "✓ " : ""}{envio.text}
          </span>
        )}
        <div className="flex items-center gap-2">
          <button onClick={onImprimir} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover">
            <Icon name="download" size={15} /> Imprimir / PDF
          </button>
          <button onClick={() => void enviar("whatsapp")} disabled={!rep || enviando !== ""} title="Enviar por WhatsApp" aria-label="Enviar por WhatsApp" className={`${iconoBtn} text-success-text`}>
            <Icon name={enviando === "whatsapp" ? "loader" : "message-circle"} size={16} className={enviando === "whatsapp" ? "animate-spin" : ""} />
          </button>
          <button onClick={() => void enviar("email")} disabled={!rep || enviando !== ""} title="Enviar por correo" aria-label="Enviar por correo" className={`${iconoBtn} text-brand`}>
            <Icon name={enviando === "email" ? "loader" : "mail"} size={16} className={enviando === "email" ? "animate-spin" : ""} />
          </button>
          {onAnular && (
            <button onClick={onAnular} title="Anular factura" aria-label="Anular factura" className={`${iconoBtn} text-error-text`}>
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

/** Documentos electrónicos ante la DIAN (/facturacion). */
function DocumentosDianView({ pathname }: { pathname: string }) {
  type F = { id: string; estado: string; total: string | number; creadoEn: string; tercero: { nombre: string } | null; pagos: { metodo: string }[]; documentoFiscal: { estado: string; tipo: string; cufe: string | null } | null };
  const { authFetch, can } = useAuth();
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<F[]>("/gestion/facturas", reload);
  const [verId, setVerId] = useState<string | null>(null);
  const [anulando, setAnulando] = useState<F | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; text: string } | null>(null);
  const totalDia = (data ?? []).filter((f) => f.estado !== "ANULADA").reduce((a, f) => a + Number(f.total), 0);

  async function anular(f: F, motivo: string) {
    setAviso(null);
    try {
      const res = await authFetch(`/ventas/${f.id}/anular`, { method: "POST", body: JSON.stringify({ motivo }) });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message ?? "No se pudo anular");
      setAviso({ ok: true, text: "Factura anulada: se devolvió el stock y se revirtió la cartera." });
      setReload((r) => r + 1);
    } catch (e) {
      setAviso({ ok: false, text: String((e as Error).message) });
    } finally { setAnulando(null); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={data ? <span className="rounded-full bg-success-soft px-2.5 py-1 text-[12px] font-semibold text-success-text">{money(totalDia)} facturado</span> : undefined} />
      {err && <ErrorBox />}
      {aviso && (
        <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${aviso.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={aviso.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {aviso.text}
        </div>
      )}
      {verId && <FacturaModal facturaId={verId} onClose={() => setVerId(null)} />}
      {anulando && <AnularModal numero={`FV-${anulando.id.slice(-5).toUpperCase()}`} onClose={() => setAnulando(null)} onConfirmar={(m) => void anular(anulando, m)} />}
      {data && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat icon="receipt" label="Facturas" value={num(data.length)} tone="brand" />
          <Stat icon="dollar-sign" label="Total" value={money(totalDia)} tone="success" />
          <Stat icon="hand-coins" label="A crédito" value={num(data.filter((f) => f.estado === "CREDITO" || f.estado === "PARCIAL").length)} tone="warning" />
        </section>
      )}
      <Card title="Documentos electrónicos DIAN" icon="file-spreadsheet">
        {!data ? <Loading /> : (
          <Table
            cols={[{ key: "num", label: "Documento" }, { key: "tipo", label: "Tipo" }, { key: "total", label: "Total", align: "right" }, { key: "cufe", label: "CUFE" }, { key: "dian", label: "Estado DIAN", badge: true }, { key: "acc", label: "", align: "right" }]}
            rows={data.map((f) => {
              const num1 = `FV-${f.id.slice(-5).toUpperCase()}`;
              // Una factura ya aceptada por la DIAN no se anula: se corrige con
              // nota crédito. Por eso el botón solo aparece si no está en firme.
              const anulable = f.estado !== "ANULADA" && f.documentoFiscal?.estado !== "ACEPTADO";
              return {
                num: <span className="font-semibold text-text-primary">{num1}</span>,
                tipo: "Factura",
                total: money(f.total),
                cufe: f.documentoFiscal?.cufe ? `${f.documentoFiscal.cufe.slice(0, 8)}…` : "—",
                dian: f.documentoFiscal?.estado ? f.documentoFiscal.estado.replace(/_/g, " ") : "Por transmitir",
                acc: (
                  <span className="inline-flex items-center gap-3">
                    <button onClick={() => setVerId(f.id)} className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand hover:underline"><Icon name="receipt" size={13} /> Ver</button>
                    {anulable && can(PERM.VENTAS_ANULAR) && (
                      <button onClick={() => setAnulando(f)} className="inline-flex items-center gap-1 text-[13px] font-semibold text-error-text hover:underline"><Icon name="x" size={13} /> Anular</button>
                    )}
                  </span>
                ),
              };
            })}
          />
        )}
      </Card>
    </>
  );
}

/**
 * Confirmación de anulación. Pide el motivo por escrito porque queda en la
 * auditoría y en el kardex: anular no es "borrar", es dejar constancia.
 */
function AnularModal({ numero, onClose, onConfirmar }: { numero: string; onClose: () => void; onConfirmar: (motivo: string) => void }) {
  const [motivo, setMotivo] = useState("");
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="alert-triangle" size={16} className="text-error-text" /> Anular {numero}
          </h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>
        <div className="space-y-3 p-4">
          <p className="text-[13px] text-text-secondary">
            Se devolverá el stock al inventario y se revertirá la cartera de esta factura.
            Solo se puede anular una factura que la DIAN todavía <b>no</b> aceptó; si ya está en firme,
            el camino correcto es una <b>nota crédito</b> (devolución).
          </p>
          <div>
            <label className={LABEL}>Motivo de la anulación</label>
            <input className={FIELD} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej: se facturó al cliente equivocado" autoFocus />
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-border-subtle px-4 py-3">
          <button onClick={onClose} className="rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
          <button
            onClick={() => onConfirmar(motivo)}
            disabled={motivo.trim().length < 4}
            className="rounded-lg bg-error-text px-4 py-2 text-[14px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            Anular factura
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── cartera: cobro y recibos de caja ───────────────────────── */

type CxcFila = {
  id: string; facturaId: string; numero: string | null; cliente: string; terceroId: string;
  documento: string; monto: string; saldo: string; estado: string;
  fechaVencimiento: string; diasVencido: number;
};
type ClienteSaldo = {
  id: string; nombre: string; documento: string; telefono: string | null;
  saldoCartera: string; limiteCredito: string; disponible: string; bloqueado: boolean;
};
type Recibo = {
  id: string; numero: string; cliente: string; documento: string; total: string;
  metodo: string; referencia: string | null; facturas: number; caja: string | null; creadoEn: string;
};

const METODOS_RECAUDO = ["EFECTIVO", "TRANSFERENCIA", "DATAFONO", "CHEQUE", "OTRO"] as const;

type VerificacionCartera = {
  ok: boolean; revisados: number; descuadrados: number; corregidos: number;
  diferencias: { nombre: string; registrado: string; real: string; diferencia: string }[];
};

function CarteraView({ pathname }: { pathname: string }) {
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<CxcFila[]>("/cartera/cxc", reload);
  const { data: clientes } = useFetch<ClienteSaldo[]>("/cartera/clientes", reload);
  const [cobrar, setCobrar] = useState<ClienteSaldo | null>(null);
  const [verCuenta, setVerCuenta] = useState<string | null>(null);
  const [chequeo, setChequeo] = useState<VerificacionCartera | null>(null);
  const [chequeando, setChequeando] = useState(false);

  const total = (data ?? []).reduce((a, c) => a + Number(c.saldo), 0);
  const mora = (data ?? []).filter((c) => c.diasVencido > 0).reduce((a, c) => a + Number(c.saldo), 0);

  async function verificar(corregir: boolean) {
    setChequeando(true);
    try {
      const res = await authFetch(corregir ? "/cartera/verificar/corregir" : "/cartera/verificar", {
        method: corregir ? "POST" : "GET",
      });
      setChequeo((await res.json()) as VerificacionCartera);
      if (corregir) setReload((r) => r + 1);
    } finally { setChequeando(false); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => void verificar(false)} disabled={chequeando} className="flex items-center gap-1.5 rounded-lg border border-border-default px-3 py-1.5 text-[13px] font-semibold text-text-secondary hover:bg-surface-2 disabled:opacity-50">
          {chequeando ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="check" size={14} />} Verificar saldos
        </button>
      } />
      {chequeo && (
        <div className={`flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-[13px] ${chequeo.ok ? "bg-success-soft text-success-text" : "bg-warning-soft text-warning-text"}`}>
          <span className="flex items-center gap-2">
            <Icon name={chequeo.ok ? "check" : "alert-triangle"} size={15} />
            {chequeo.ok
              ? `Los saldos de cartera cuadran con las facturas (${chequeo.revisados} clientes revisados).`
              : `${chequeo.descuadrados} cliente(s) con el saldo descuadrado respecto a sus facturas: ${chequeo.diferencias.slice(0, 3).map((d) => `${d.nombre} (${money(d.registrado)} vs ${money(d.real)})`).join(", ")}${chequeo.diferencias.length > 3 ? "…" : ""}`}
            {chequeo.corregidos > 0 && ` Corregidos: ${chequeo.corregidos}.`}
          </span>
          {!chequeo.ok && chequeo.corregidos === 0 && (
            <button onClick={() => void verificar(true)} disabled={chequeando} className="rounded-lg bg-warning-text px-3 py-1.5 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-50">
              Corregir saldos
            </button>
          )}
        </div>
      )}
      {err && <ErrorBox msg="¿Tu usuario tiene el permiso cartera.gestionar?" />}
      {cobrar && (
        <ReciboModal
          cliente={cobrar}
          onClose={() => setCobrar(null)}
          onHecho={() => { setCobrar(null); setReload((r) => r + 1); }}
        />
      )}
      {verCuenta && <EstadoCuentaModal terceroId={verCuenta} onClose={() => setVerCuenta(null)} />}

      {data && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat icon="hand-coins" label="Cartera total" value={money(total)} tone="warning" />
          <Stat icon="alert-triangle" label="En mora" value={money(mora)} tone="warning" />
          <Stat icon="users" label="Cuentas por cobrar" value={num(data.length)} tone="accent" />
        </section>
      )}

      <Card title="Clientes con saldo — cobrar" icon="users">
        {!clientes ? <Loading /> : clientes.length === 0 ? <Empty text="Ningún cliente debe plata." /> : (
          <Table
            cols={[
              { key: "cliente", label: "Cliente" }, { key: "doc", label: "Documento" },
              { key: "saldo", label: "Debe", align: "right" }, { key: "cupo", label: "Cupo disponible", align: "right" },
              { key: "acc", label: "", align: "right" },
            ]}
            rows={clientes.map((c) => ({
              cliente: (
                <button onClick={() => setVerCuenta(c.id)} className="text-left font-semibold text-text-primary hover:text-brand hover:underline">
                  {c.nombre}{c.bloqueado && <span className="ml-1.5 rounded-full bg-error-soft px-1.5 py-0.5 text-[11px] font-semibold text-error-text">Bloqueado</span>}
                </button>
              ),
              doc: c.documento,
              saldo: <span className="font-semibold text-warning-text">{money(c.saldoCartera)}</span>,
              cupo: Number(c.limiteCredito) > 0 ? money(c.disponible) : "Sin límite",
              acc: (
                <button onClick={() => setCobrar(c)} className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
                  <Icon name="hand-coins" size={13} /> Registrar pago
                </button>
              ),
            }))}
          />
        )}
      </Card>

      <Card title="Facturas pendientes de cobro" icon="hand-coins">
        {!data ? <Loading /> : data.length === 0 ? <Empty text="No hay cartera pendiente." /> : (
          <Table
            cols={[
              { key: "num", label: "Factura" }, { key: "cliente", label: "Cliente" },
              { key: "monto", label: "Valor", align: "right" }, { key: "saldo", label: "Saldo", align: "right" },
              { key: "vence", label: "Vence" }, { key: "dias", label: "Días", align: "right" },
              { key: "estado", label: "Estado", badge: true },
            ]}
            rows={data.map((c) => ({
              num: <span className="font-semibold text-text-primary">{c.numero ?? "—"}</span>,
              cliente: c.cliente,
              monto: money(c.monto),
              saldo: <span className="font-semibold">{money(c.saldo)}</span>,
              vence: new Date(c.fechaVencimiento).toLocaleDateString("es-CO"),
              dias: c.diasVencido > 0 ? `+${c.diasVencido}` : "—",
              estado: c.diasVencido > 0 ? "Mora" : "Al día",
            }))}
          />
        )}
      </Card>
    </>
  );
}

/**
 * Registrar el pago de un cliente. Por defecto imputa FIFO (la factura más
 * vencida primero), que es lo que hace un cobrador; el modo dirigido permite
 * decir exactamente a qué factura va cada peso.
 */
function ReciboModal({ cliente, onClose, onHecho }: { cliente: ClienteSaldo; onClose: () => void; onHecho: (r: Recibo) => void }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [cuentas, setCuentas] = useState<CxcFila[] | null>(null);
  const [monto, setMonto] = useState("");
  const [metodo, setMetodo] = useState<(typeof METODOS_RECAUDO)[number]>("EFECTIVO");
  const [referencia, setReferencia] = useState("");
  const [dirigido, setDirigido] = useState(false);
  const [aplic, setAplic] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    void api<CxcFila[]>(`/cartera/cxc?terceroId=${cliente.id}`).then(setCuentas).catch(() => setCuentas([]));
  }, [api, cliente.id]);

  const deuda = (cuentas ?? []).reduce((a, c) => a + Number(c.saldo), 0);
  const sumaDirigida = Object.values(aplic).reduce((a, v) => a + (Number(v) || 0), 0);
  const totalCobrar = dirigido ? sumaDirigida : Number(monto) || 0;

  async function guardar() {
    setErr(""); setGuardando(true);
    try {
      const body: Record<string, unknown> = { terceroId: cliente.id, metodo, referencia: referencia || undefined };
      if (dirigido) {
        body.abonos = Object.entries(aplic)
          .filter(([, v]) => Number(v) > 0)
          .map(([cxcId, v]) => ({ cxcId, monto: Number(v) }));
      } else {
        body.monto = Number(monto);
      }
      const res = await authFetch("/cartera/recibos", { method: "POST", body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message ?? "No se pudo registrar el pago");
      onHecho(json as Recibo);
    } catch (e) {
      setErr(String((e as Error).message));
    } finally { setGuardando(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="hand-coins" size={16} className="text-brand" /> Recibo de caja · {cliente.nombre}
          </h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <div className="flex-1 space-y-4 overflow-auto p-4">
          <div className="rounded-lg bg-surface-2 px-3 py-2.5 text-[13px] text-text-secondary">
            Debe <span className="font-semibold text-text-primary">{money(deuda)}</span> en {cuentas?.length ?? 0} factura(s).
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className={LABEL}>Medio de pago</label>
              <select className={FIELD} value={metodo} onChange={(e) => setMetodo(e.target.value as typeof metodo)}>
                {METODOS_RECAUDO.map((m) => <option key={m} value={m}>{m.charAt(0) + m.slice(1).toLowerCase()}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL}>Referencia</label>
              <input className={FIELD} value={referencia} onChange={(e) => setReferencia(e.target.value)} placeholder="Nº consignación / voucher" />
            </div>
            {!dirigido && (
              <div>
                <label className={LABEL}>Monto recibido</label>
                <input className={FIELD} inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="0" />
              </div>
            )}
          </div>

          {metodo === "EFECTIVO" && (
            <p className="text-[12px] text-text-tertiary">
              El efectivo se suma al arqueo de tu turno de caja abierto. Sin turno abierto no se puede recibir efectivo.
            </p>
          )}

          <div className="flex items-center justify-between border-t border-border-subtle pt-3">
            <span className="text-[13px] font-semibold text-text-secondary">
              {dirigido ? "Imputación dirigida (tú eliges las facturas)" : "Imputación automática: paga primero lo más vencido"}
            </span>
            <button onClick={() => setDirigido((d) => !d)} className="text-[13px] font-semibold text-brand hover:underline">
              {dirigido ? "Usar automática" : "Elegir facturas"}
            </button>
          </div>

          {!cuentas ? <Loading /> : (
            <Table
              cols={[
                { key: "num", label: "Factura" }, { key: "vence", label: "Vence" },
                { key: "dias", label: "Días", align: "right" }, { key: "saldo", label: "Saldo", align: "right" },
                ...(dirigido ? [{ key: "abono", label: "Abonar", align: "right" as const }] : []),
              ]}
              rows={cuentas.map((c) => ({
                num: <span className="font-semibold text-text-primary">{c.numero ?? "—"}</span>,
                vence: new Date(c.fechaVencimiento).toLocaleDateString("es-CO"),
                dias: c.diasVencido > 0 ? <span className="font-semibold text-warning-text">+{c.diasVencido}</span> : "—",
                saldo: money(c.saldo),
                abono: (
                  <input
                    className="w-28 rounded-md border border-border-default bg-canvas px-2 py-1 text-right text-[13px]"
                    inputMode="decimal"
                    value={aplic[c.id] ?? ""}
                    onChange={(e) => setAplic((a) => ({ ...a, [c.id]: e.target.value }))}
                    placeholder="0"
                  />
                ),
              }))}
            />
          )}

          {err && <div className="rounded-lg bg-error-soft px-3 py-2 text-[13px] font-semibold text-error-text">{err}</div>}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border-subtle px-4 py-3">
          <span className="text-[14px] text-text-secondary">
            Total a registrar <span className="ml-1 text-[15px] font-bold text-text-primary">{money(totalCobrar)}</span>
          </span>
          <button
            onClick={() => void guardar()}
            disabled={guardando || totalCobrar <= 0}
            className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
          >
            {guardando ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="check" size={14} />} Registrar pago
          </button>
        </div>
      </div>
    </div>
  );
}

function EstadoCuentaModal({ terceroId, onClose }: { terceroId: string; onClose: () => void }) {
  type EC = {
    cliente: { nombre: string; documento: string; saldoCartera: string; limiteCredito: string; disponible: string; bloqueado: boolean };
    resumen: { pendiente: string; vencido: string; cuentas: number };
    cuentas: CxcFila[];
    recibos: Recibo[];
  };
  const api = useApi();
  const [data, setData] = useState<EC | null | undefined>(undefined);
  useEffect(() => { void api<EC>(`/cartera/estado-cuenta/${terceroId}`).then(setData).catch(() => setData(null)); }, [api, terceroId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="file-text" size={16} className="text-brand" /> Estado de cuenta{data ? ` · ${data.cliente.nombre}` : ""}
          </h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>
        <div className="flex-1 space-y-4 overflow-auto p-4">
          {data === undefined ? <Loading /> : !data ? <ErrorBox /> : (
            <>
              <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Stat icon="hand-coins" label="Debe" value={money(data.resumen.pendiente)} tone="warning" />
                <Stat icon="alert-triangle" label="Vencido" value={money(data.resumen.vencido)} tone="warning" />
                <Stat icon="credit-card" label="Cupo disponible" value={Number(data.cliente.limiteCredito) > 0 ? money(data.cliente.disponible) : "Sin límite"} tone="accent" />
              </section>
              <Card title="Facturas" icon="receipt">
                {data.cuentas.length === 0 ? <Empty text="Sin facturas a crédito." /> : (
                  <Table
                    cols={[{ key: "num", label: "Factura" }, { key: "monto", label: "Valor", align: "right" }, { key: "saldo", label: "Saldo", align: "right" }, { key: "vence", label: "Vence" }, { key: "estado", label: "Estado", badge: true }]}
                    rows={data.cuentas.map((c) => ({
                      num: c.numero ?? "—", monto: money(c.monto), saldo: money(c.saldo),
                      vence: new Date(c.fechaVencimiento).toLocaleDateString("es-CO"),
                      estado: c.estado.charAt(0) + c.estado.slice(1).toLowerCase(),
                    }))}
                  />
                )}
              </Card>
              <Card title="Pagos recibidos" icon="hand-coins">
                {data.recibos.length === 0 ? <Empty text="Aún no ha pagado nada." /> : (
                  <Table
                    cols={[{ key: "num", label: "Recibo" }, { key: "fecha", label: "Fecha" }, { key: "metodo", label: "Medio" }, { key: "total", label: "Valor", align: "right" }]}
                    rows={data.recibos.map((r) => ({
                      num: <span className="font-semibold text-text-primary">{r.numero}</span>,
                      fecha: new Date(r.creadoEn).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }),
                      metodo: r.metodo.charAt(0) + r.metodo.slice(1).toLowerCase(),
                      total: money(r.total),
                    }))}
                  />
                )}
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RecibosView({ pathname }: { pathname: string }) {
  const { data, err } = useFetch<Recibo[]>("/cartera/recibos");
  const total = (data ?? []).reduce((a, r) => a + Number(r.total), 0);
  return (
    <>
      <PageHead pathname={pathname} />
      {err && <ErrorBox msg="¿Tu usuario tiene el permiso cartera.gestionar?" />}
      {data && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Stat icon="receipt" label="Recibos" value={num(data.length)} tone="brand" />
          <Stat icon="dollar-sign" label="Recaudado" value={money(total)} tone="success" />
        </section>
      )}
      <Card title="Recibos de caja (recaudo de cartera)" icon="hand-coins">
        {!data ? <Loading /> : data.length === 0 ? (
          <Empty text="Aún no se ha registrado ningún pago de cartera. Se hacen desde Clientes › Cartera." />
        ) : (
          <Table
            cols={[
              { key: "num", label: "Recibo" }, { key: "fecha", label: "Fecha" }, { key: "cliente", label: "Cliente" },
              { key: "metodo", label: "Medio" }, { key: "ref", label: "Referencia" },
              { key: "facturas", label: "Facturas", align: "right" }, { key: "caja", label: "Caja" },
              { key: "total", label: "Valor", align: "right" },
            ]}
            rows={data.map((r) => ({
              num: <span className="font-semibold text-text-primary">{r.numero}</span>,
              fecha: new Date(r.creadoEn).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }),
              cliente: r.cliente,
              metodo: r.metodo.charAt(0) + r.metodo.slice(1).toLowerCase(),
              ref: r.referencia ?? "—",
              facturas: num(r.facturas),
              caja: r.caja ?? "—",
              total: <span className="font-semibold text-success-text">{money(r.total)}</span>,
            }))}
          />
        )}
      </Card>
    </>
  );
}

type TurnoHist = {
  id: string; estado: string; fondoInicial: string | number; diferencia: string | number | null;
  abiertoEn: string; cerradoEn: string | null;
  caja: { nombre: string; bodega: { nombre: string } }; cajero: { nombre: string };
  _count: { facturas: number; sangrias: number };
};

/**
 * Cajas › Apertura y cierre. Es la alternativa al POS para el trámite de caja:
 * antes el ÚNICO camino para abrir un turno era entrar a /pos (que hace de
 * gate), lo que obligaba a pasar por el punto de venta para algo que no es
 * vender — y dejaba sin salida a quien abre la caja solo para cobrar cartera o
 * registrar una sangría. El gate del POS sigue existiendo; ya no es el único.
 */
function AperturaCajaView({ pathname }: { pathname: string }) {
  // Misma razón que en el POS: la franja de abajo abre la caja, y sin compartir
  // estado esta pantalla se quedaba sin enterarse.
  return (
    <TurnoCajaProvider>
      <AperturaCajaContenido pathname={pathname} />
    </TurnoCajaProvider>
  );
}

function AperturaCajaContenido({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const { turno, cerrar: olvidarTurno } = useCajaCompartida();
  const [efectivo, setEfectivo] = useState<EfectivoTurno | null>(null);
  const [cerrando, setCerrando] = useState(false);
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<TurnoHist[]>("/gestion/turnos-caja", reload);


  // Efectivo en vivo del turno: es lo que la cajera necesita ver antes de
  // sacar plata o de contar para el cierre.
  useEffect(() => {
    if (!turno) { setEfectivo(null); return; }
    let ok = true;
    void api<EfectivoTurno>(`/cajas/turnos/${turno.id}/efectivo`)
      .then((d) => ok && setEfectivo(d))
      .catch(() => ok && setEfectivo(null));
    return () => { ok = false; };
  }, [api, turno]);

  const abiertos = (data ?? []).filter((t) => t.estado === "ABIERTO");

  return (
    <>
      <PageHead pathname={pathname} actions={
        turno ? (
          <Link href="/pos" className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
            <Icon name="shopping-cart" size={14} /> Ir al punto de venta
          </Link>
        ) : undefined
      } />
      {err && <ErrorBox />}

      {turno === undefined ? <Loading /> : !turno ? (
        <div className="flex flex-col gap-3">
          {/* La MISMA franja del Panel y del POS: una sola forma de abrir caja
              en todo el sistema, en vez de una tarjeta distinta por pantalla. */}
          <FranjaCaja compacta />
          <p className="text-[12px] text-text-tertiary">
            Al abrir la caja quedas habilitado para vender en el{" "}
            <Link href="/pos" className="font-semibold text-brand hover:underline">punto de venta</Link>, cobrar cartera y registrar sangrías.
          </p>
        </div>
      ) : (
        <Card title="Tu turno abierto" icon="wallet" right={
          <span className="text-[12px] text-text-tertiary">
            desde {new Date(turno.abiertoEn).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}
          </span>
        }>
          <div className="flex flex-col gap-3 p-2">
            <div className="flex items-center gap-3 rounded-lg border border-border-subtle bg-canvas p-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-success-soft text-success-text"><Icon name="wallet" size={18} /></span>
              <div className="flex-1">
                <p className="text-[14px] font-bold text-text-primary">{turno.caja.nombre}</p>
                <p className="text-[12px] text-text-tertiary">Sede {turno.caja.bodega.nombre} · base {money(turno.fondoInicial)}</p>
              </div>
              <span className="rounded-full bg-success-soft px-2.5 py-1 text-[12px] font-semibold text-success-text">Abierta</span>
            </div>

            {efectivo && (
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-surface-2 p-3 text-[13px] sm:grid-cols-3">
                <div><span className="text-text-tertiary">Base</span><div className="font-semibold text-text-primary">{money(efectivo.fondoInicial)}</div></div>
                <div><span className="text-text-tertiary">Ventas efectivo</span><div className="font-semibold text-text-primary">{money(efectivo.ventasEfectivo)}</div></div>
                <div><span className="text-text-tertiary">Cartera cobrada</span><div className="font-semibold text-text-primary">{money(efectivo.recaudoCartera)}</div></div>
                <div><span className="text-text-tertiary">Sangrías</span><div className="font-semibold text-warning-text">− {money(efectivo.sangrias)}</div></div>
                <div><span className="text-text-tertiary">Devoluciones</span><div className="font-semibold text-warning-text">− {money(efectivo.devoluciones)}</div></div>
                <div><span className="text-text-tertiary">Hay en caja</span><div className="text-[14px] font-bold text-brand">{money(efectivo.disponible)}</div></div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Link href="/cajas/sangrias" className="flex items-center gap-1.5 rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-primary hover:bg-surface-2">
                <Icon name="dollar-sign" size={15} /> Registrar sangría
              </Link>
              <button onClick={() => setCerrando(true)} className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover">
                <Icon name="lock" size={15} /> Cerrar turno y arquear
              </button>
            </div>
            <p className="text-[12px] text-text-tertiary">
              El cierre es un <span className="font-semibold">arqueo ciego</span>: cuentas el efectivo sin ver el teórico y el sistema calcula la diferencia.
            </p>
          </div>
        </Card>
      )}

      {data && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat icon="wallet" label="Turnos registrados" value={num(data.length)} tone="brand" />
          <Stat icon="check" label="Abiertos ahora" value={num(abiertos.length)} tone="success" />
          <Stat icon="banknote" label="Base en la calle" value={money(abiertos.reduce((a, t) => a + Number(t.fondoInicial), 0))} tone="accent" />
        </section>
      )}

      <Card title="Historial de turnos" icon="wallet">
        {!data ? <Loading /> : (
          <Table
            cols={[{ key: "caja", label: "Caja" }, { key: "cajero", label: "Cajero" }, { key: "fondo", label: "Fondo inicial", align: "right" }, { key: "facturas", label: "Facturas", align: "right" }, { key: "dif", label: "Diferencia", align: "right" }, { key: "abierto", label: "Apertura" }, { key: "estado", label: "Estado", badge: true }]}
            rows={data.map((t) => {
              const dif = t.diferencia === null ? null : Number(t.diferencia);
              return {
                caja: <span className="font-semibold text-text-primary">{t.caja.nombre}</span>,
                cajero: t.cajero.nombre,
                fondo: money(t.fondoInicial),
                facturas: num(t._count.facturas),
                dif: dif === null ? <span className="text-text-tertiary">—</span> : (
                  <span className={dif === 0 ? "text-text-secondary" : dif > 0 ? "font-semibold text-warning-text" : "font-semibold text-error-text"}>
                    {dif > 0 ? "+" : ""}{money(dif)}
                  </span>
                ),
                abierto: new Date(t.abiertoEn).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }),
                estado: t.estado === "ABIERTO" ? "Abierta" : "Cerrada",
              };
            })}
          />
        )}
      </Card>

      {cerrando && turno && (
        <CerrarTurnoModal
          turno={turno}
          onClose={() => setCerrando(false)}
          onCerrado={() => { setCerrando(false); olvidarTurno(); setReload((n) => n + 1); }}
        />
      )}
    </>
  );
}

/* ───────────────────────── administración de cajas ───────────────────────── */

type CajaAdmin = {
  id: string; nombre: string; activa: boolean; fondoBase: string | number; bodegaId: string;
  bodega: SedeBodega;
  turnoAbierto: { cajero?: { nombre?: string | null; email?: string | null } } | null;
  cajeros: { id: string; nombre: string; email: string }[];
  totalTurnos: number;
};

/**
 * Mensaje legible de una respuesta de error del API.
 *
 * Lee el cuerpo UNA sola vez (un `Response` no se puede consumir dos veces) y
 * delega el desenvuelto en `mensajeDeError`, que es el único sitio que sabe de
 * los sobres de Nest, de las listas de class-validator y del HTML del proxy.
 */
async function mensajeError(res: Response): Promise<string> {
  const txt = await res.text().catch(() => "");
  return mensajeDeError(new Error(txt), `No se pudo completar la operación (error ${res.status}).`);
}

/**
 * Administración › Cajas: crear, editar y dar de baja las cajas de cada sede.
 *
 * La baja es LÓGICA (`activa:false`), no un borrado: los turnos, arqueos y
 * facturas históricos apuntan a la caja, y borrar la fila dejaría el historial
 * sin dueño. Una caja dada de baja desaparece de la apertura de turno y se
 * puede reactivar cuando haga falta.
 */
function AdminCajasView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [cajas, setCajas] = useState<CajaAdmin[] | null>(null);
  const [bodegas, setBodegas] = useState<SedeBodega[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ nombre: "", bodegaId: "", fondoBase: "" });
  const [edit, setEdit] = useState<{ id: string; nombre: string; bodegaId: string; fondoBase: string } | null>(null);
  const [confirmarBaja, setConfirmarBaja] = useState("");
  const [confirmarBorrado, setConfirmarBorrado] = useState("");
  /** Caja que este navegador abrirá por defecto (ver `CAJA_TERMINAL_KEY`). */
  const [terminal, setTerminal] = useState<string | null>(null);
  useEffect(() => {
    try { setTerminal(window.localStorage.getItem(CAJA_TERMINAL_KEY)); } catch { /* incógnito */ }
  }, []);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  /** Borrado real: solo lo ofrece la fila cuando la caja no tiene turnos. */
  async function borrarCaja(id: string, nombre: string) {
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/cajas/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await mensajeError(res));
      setConfirmarBorrado("");
      setMsg({ ok: true, text: `Caja ${nombre} eliminada.` });
      setReload((n) => n + 1);
    } catch (e) {
      setMsg({ ok: false, text: mensajeDeError(e, "No se pudo eliminar la caja.") });
    } finally { setBusy(false); }
  }

  useEffect(() => {
    void api<CajaAdmin[]>("/cajas?incluirInactivas=1").then(setCajas).catch(() => setCajas([]));
    void api<SedeBodega[]>("/inventario/bodegas")
      .then((b) => { setBodegas(b); setF((s) => ({ ...s, bodegaId: s.bodegaId || b[0]?.id || "" })); })
      .catch(() => {});
  }, [api, reload]);

  const activas = (cajas ?? []).filter((c) => c.activa);
  const inactivas = (cajas ?? []).filter((c) => !c.activa);
  const porSede = activas.reduce<Record<string, { sede: SedeBodega; cajas: CajaAdmin[] }>>((acc, c) => {
    (acc[c.bodega.id] ??= { sede: c.bodega, cajas: [] }).cajas.push(c);
    return acc;
  }, {});

  async function crearCaja(e: React.FormEvent) {
    e.preventDefault();
    if (!f.nombre.trim() || !f.bodegaId) { setMsg({ ok: false, text: "Nombre y sede son obligatorios." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/cajas", { method: "POST", body: JSON.stringify({ nombre: f.nombre.trim(), bodegaId: f.bodegaId, fondoBase: Number(f.fondoBase) || 0 }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `Caja ${f.nombre} creada.` });
      setF((s) => ({ ...s, nombre: "", fondoBase: "" }));
      setReload((n) => n + 1);
    } catch (e2) {
      setMsg({ ok: false, text: `No se pudo crear: ${(e2 as Error).message}` });
    } finally { setBusy(false); }
  }

  async function patch(id: string, body: Record<string, unknown>, exito: string) {
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/cajas/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: exito });
      setEdit(null); setConfirmarBaja("");
      setReload((n) => n + 1);
    } catch (e2) {
      setMsg({ ok: false, text: (e2 as Error).message });
    } finally { setBusy(false); }
  }

  // Función que devuelve JSX, NO un componente anidado: definir un componente
  // dentro del render le cambia la identidad en cada tecleo y React remontaría
  // los inputs (perdiendo el foco a la primera letra del nombre).
  const ficha = (c: CajaAdmin) => {
    const editando = edit?.id === c.id;
    const confirmando = confirmarBaja === c.id;
    const borrando = confirmarBorrado === c.id;
    return (
      <div key={c.id} className={`flex flex-col gap-2 rounded-lg border px-3 py-2.5 ${c.activa ? "border-border-subtle bg-canvas" : "border-dashed border-border-default bg-surface-2 opacity-80"}`}>
        <div className="flex items-center gap-2">
          <Icon name="wallet" size={15} className={c.activa ? "text-brand" : "text-text-tertiary"} />
          <span className="flex-1 text-[14px] font-semibold text-text-primary">{c.nombre}</span>
          {!c.activa
            ? <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-semibold text-text-tertiary ring-1 ring-border-subtle">De baja</span>
            : c.turnoAbierto
              ? <span className="rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-semibold text-success-text">Turno abierto</span>
              : <span className="rounded-full bg-canvas px-2 py-0.5 text-[11px] font-semibold text-text-tertiary ring-1 ring-border-subtle">Libre</span>}
        </div>

        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-text-tertiary">
          <span>Base: <span className="font-semibold text-text-secondary">{money(c.fondoBase)}</span></span>
          <span>Sede: <span className="font-semibold text-text-secondary">{c.bodega.nombre}</span></span>
          <span>{num(c.totalTurnos)} turno{c.totalTurnos === 1 ? "" : "s"}</span>
          {c.cajeros.length > 0 && (
            <span className="flex items-center gap-1"><Icon name="users" size={11} /> {c.cajeros.map((u) => u.nombre || u.email).join(", ")}</span>
          )}
        </div>

        {editando ? (
          <div className="flex flex-col gap-2 border-t border-border-subtle pt-2">
            <input className={FIELD} value={edit.nombre} onChange={(e) => setEdit({ ...edit, nombre: e.target.value })} placeholder="Nombre de la caja" autoFocus />
            {/* Va aparte de <CampoBodega> por el `disabled` del turno abierto. */}
            {bodegas.length > 1 && (
              <>
                <select className={FIELD} value={edit.bodegaId} onChange={(e) => setEdit({ ...edit, bodegaId: e.target.value })} disabled={!!c.turnoAbierto}>
                  {bodegas.map((b) => <option key={b.id} value={b.id}>{b.nombre}</option>)}
                </select>
                {c.turnoAbierto && <p className="text-[12px] text-warning-text">Con el turno abierto no se puede cambiar de sede.</p>}
              </>
            )}
            <input className={FIELD} type="number" min="0" step="any" value={edit.fondoBase} onChange={(e) => setEdit({ ...edit, fondoBase: e.target.value })} placeholder="Base de efectivo" />
            <div className="flex gap-2">
              <BotonAccion
                icono="check" textoCargando="Guardando…"
                disabled={!edit.nombre.trim()}
                onClick={() => patch(c.id, { nombre: edit.nombre.trim(), bodegaId: edit.bodegaId, fondoBase: Number(edit.fondoBase) || 0 }, `Caja ${edit.nombre} actualizada.`)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover"
              >
                Guardar
              </BotonAccion>
              <button onClick={() => setEdit(null)} className="rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
            </div>
          </div>
        ) : confirmando ? (
          <div className="flex flex-col gap-2 border-t border-border-subtle pt-2">
            <p className="text-[12px] text-text-secondary">
              La caja deja de aparecer en la apertura de turno. Sus {num(c.totalTurnos)} turno{c.totalTurnos === 1 ? "" : "s"} e historial se conservan y puedes reactivarla después.
            </p>
            <div className="flex gap-2">
              <BotonAccion
                icono="trash" textoCargando="Dando de baja…"
                onClick={() => patch(c.id, { activa: false }, `Caja ${c.nombre} dada de baja.`)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-error-text px-3 py-2 text-[13px] font-semibold text-white hover:opacity-90"
              >
                Sí, dar de baja
              </BotonAccion>
              <button onClick={() => setConfirmarBaja("")} className="rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
            </div>
          </div>
        ) : borrando ? (
          <div className="flex flex-col gap-2 border-t border-border-subtle pt-2">
            <p className="text-[13px] text-text-secondary">
              ¿Eliminar <b>{c.nombre}</b> definitivamente? Nunca se usó, así que no hay arqueos ni ventas que perder.
            </p>
            <div className="flex gap-2">
              <BotonAccion
                icono="x" textoCargando="Eliminando…"
                onClick={() => borrarCaja(c.id, c.nombre)}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-error-text px-3 py-2 text-[13px] font-semibold text-white hover:opacity-90"
              >
                Sí, eliminar
              </BotonAccion>
              <button onClick={() => setConfirmarBorrado("")} className="rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary hover:bg-surface-2">
                Cancelar
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3 border-t border-border-subtle pt-2">
            {c.activa ? (
              <>
                <button onClick={() => { setMsg(null); setConfirmarBaja(""); setEdit({ id: c.id, nombre: c.nombre, bodegaId: c.bodegaId ?? c.bodega.id, fondoBase: String(Number(c.fondoBase)) }); }} className="flex items-center gap-1 text-[12px] font-semibold text-brand hover:underline">
                  <Icon name="pencil" size={12} /> Editar
                </button>
                <button onClick={() => { setMsg(null); setEdit(null); setConfirmarBaja(c.id); }} className="flex items-center gap-1 text-[12px] font-semibold text-error-text hover:underline">
                  <Icon name="trash" size={12} /> Dar de baja
                </button>
                {/*
                  Eliminar y dar de baja NO son lo mismo, y por eso conviven:
                  en cuanto una caja tuvo un turno, sus arqueos y sus ventas
                  cuelgan de ella. Solo se ofrece borrar la que nunca se usó
                  —la creada con el nombre mal escrito—; el backend lo vuelve a
                  comprobar y explica por qué si no se puede.
                */}
                {/*
                  Esto es lo que reemplaza al desplegable que salía en el Panel:
                  la terminal se ata a una caja UNA vez, y quien la usa ya no
                  vuelve a elegir. Es una preferencia del navegador —cada equipo
                  del mostrador tiene la suya—, por eso vive en localStorage y no
                  en la base.
                */}
                <button
                  onClick={() => {
                    try { window.localStorage.setItem(CAJA_TERMINAL_KEY, c.id); } catch { /* incógnito */ }
                    setTerminal(c.id);
                    setMsg({ ok: true, text: `Este equipo abrirá ${c.nombre} de ahora en adelante.` });
                  }}
                  disabled={terminal === c.id}
                  className="flex items-center gap-1 text-[12px] font-semibold text-text-secondary hover:underline disabled:opacity-45 disabled:hover:no-underline"
                >
                  <Icon name="wallet" size={12} /> {terminal === c.id ? "Caja de este equipo" : "Usar en este equipo"}
                </button>
                {c.totalTurnos === 0 && (
                  <button
                    onClick={() => { setMsg(null); setEdit(null); setConfirmarBorrado(c.id); }}
                    className="flex items-center gap-1 text-[12px] font-semibold text-error-text hover:underline"
                  >
                    <Icon name="x" size={12} /> Eliminar
                  </button>
                )}
              </>
            ) : (
              <BotonAccion
                icono="repeat" textoCargando="Reactivando…"
                onClick={() => patch(c.id, { activa: true }, `Caja ${c.nombre} reactivada.`)}
                className="flex items-center gap-1 text-[12px] font-semibold text-brand hover:underline"
              >
                Reactivar
              </BotonAccion>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => { setOpen((v) => !v); setMsg(null); }} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nueva caja"}
        </button>
      } />

      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Nueva caja en una sede" icon="wallet">
          <form onSubmit={crearCaja} className="flex flex-col gap-4 p-2 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label className={LABEL}>Nombre de la caja</label>
              <input className={FIELD} value={f.nombre} onChange={(e) => setF((s) => ({ ...s, nombre: e.target.value }))} placeholder="Caja 2" />
            </div>
            {bodegas.length > 1 && (
              <div className="flex-1">
                <CampoBodega label="Sede" bodegas={bodegas} value={f.bodegaId} onChange={(id) => setF((s) => ({ ...s, bodegaId: id }))} />
              </div>
            )}
            <div className="flex-1">
              <label className={LABEL}>Base de efectivo</label>
              <input className={FIELD} type="number" min="0" step="any" value={f.fondoBase} onChange={(e) => setF((s) => ({ ...s, fondoBase: e.target.value }))} placeholder="200000" />
            </div>
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Crear
            </button>
          </form>
        </SheetCard>
      )}

      {msg && (
        <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}
        </div>
      )}

      <Card title="Cajas por sede" icon="package-check" right={
        <span className="text-[12px] text-text-tertiary">
          {cajas === null ? "Contando…" : `${num(activas.length)} activa${activas.length === 1 ? "" : "s"}`}
        </span>
      }>
        {!cajas ? <Loading /> : activas.length === 0 ? <Empty text="Aún no hay cajas activas." /> : (
          <div className="flex flex-col gap-4 p-1">
            {Object.values(porSede).map(({ sede, cajas }) => (
              <div key={sede.id}>
                <p className="mb-2 flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-wide text-text-tertiary"><Icon name="warehouse" size={13} /> {sede.nombre}</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {cajas.map(ficha)}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {inactivas.length > 0 && (
        <Card title="Cajas dadas de baja" icon="folder" right={
          <span className="text-[12px] text-text-tertiary">el historial se conserva</span>
        }>
          <div className="grid grid-cols-1 gap-2 p-1 sm:grid-cols-2 lg:grid-cols-3">
            {inactivas.map(ficha)}
          </div>
        </Card>
      )}
    </>
  );
}

/* ───────────────────────── configuración de la empresa ───────────────────────── */

type Empresa = {
  id: string; razonSocial: string; nit: string; dv: string | null;
  direccion: string | null; telefono: string | null; email: string | null; logoUrl: string | null;
  redondeoCop: number; basculaActiva: boolean; basculaPrefijo: string; basculaDivisorPeso: number;
  actualizadoEn: string;
};

const LOGO_MAX_BYTES = 200 * 1024;

/**
 * Datos de la empresa: lo primero que se toca al montar un cliente. Hasta
 * ahora la razón social y el NIT que salen impresos en la factura solo se
 * podían cambiar por psql.
 *
 * Solo se editan los campos que el sistema REALMENTE usa hoy (identidad para
 * la representación gráfica, redondeo del efectivo y lectura de báscula). Lo
 * de DIAN y el adaptador contable no está aquí a propósito: se resuelve por
 * variable de entorno y sus claves no deben pasar por el navegador.
 */
function ConfiguracionEmpresaView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [f, setF] = useState<Partial<Empresa> | null>(null);
  const [nueva, setNueva] = useState(false); // aún sin configurar
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api<Empresa | null>("/configuracion/empresa")
      .then((e) => {
        setNueva(!e);
        setF(e ?? { razonSocial: "", nit: "", redondeoCop: 50, basculaActiva: false, basculaPrefijo: "20", basculaDivisorPeso: 1000 });
      })
      .catch(() => setF({}));
  }, [api]);

  const set = (patch: Partial<Empresa>) => setF((s) => ({ ...(s ?? {}), ...patch }));

  function cargarLogo(file: File) {
    if (file.size > LOGO_MAX_BYTES) {
      setMsg({ ok: false, text: `El logo pesa ${Math.round(file.size / 1024)} KB. Usa una imagen de menos de 200 KB.` });
      return;
    }
    const r = new FileReader();
    r.onload = () => { set({ logoUrl: String(r.result) }); setMsg(null); };
    r.readAsDataURL(file);
  }

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!f?.razonSocial?.trim() || !f?.nit?.trim()) {
      setMsg({ ok: false, text: "La razón social y el NIT son obligatorios: son el emisor de la factura." });
      return;
    }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/configuracion/empresa", {
        method: "PATCH",
        body: JSON.stringify({
          razonSocial: f.razonSocial.trim(), nit: f.nit.trim(), dv: f.dv ?? "",
          direccion: f.direccion ?? "", telefono: f.telefono ?? "", email: f.email ?? "",
          logoUrl: f.logoUrl ?? "",
          redondeoCop: Number(f.redondeoCop) || 0,
          basculaActiva: !!f.basculaActiva,
          basculaPrefijo: f.basculaPrefijo || "20",
          basculaDivisorPeso: Number(f.basculaDivisorPeso) || 1000,
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setNueva(false);
      setMsg({ ok: true, text: "Datos guardados. Ya salen en las facturas que se emitan de ahora en adelante." });
    } catch (e2) {
      setMsg({ ok: false, text: (e2 as Error).message });
    } finally { setBusy(false); }
  }

  if (!f) return (<><PageHead pathname={pathname} /><Loading /></>);

  return (
    <>
      <PageHead pathname={pathname} />
      {nueva && (
        <div className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-warning-text">
          <Icon name="alert-triangle" size={15} className="mt-0.5 shrink-0" />
          <span>El sistema todavía no tiene los datos de la empresa. Sin razón social y NIT, las facturas salen sin emisor.</span>
        </div>
      )}
      <form onSubmit={guardar} className="flex flex-col gap-4">
        <Card title="Identidad · lo que se imprime en la factura" icon="settings">
          <div className="grid grid-cols-1 gap-4 p-2 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={LABEL}>Razón social *</label>
              <input className={FIELD} value={f.razonSocial ?? ""} onChange={(e) => set({ razonSocial: e.target.value })} placeholder="Ferretería El Tornillo SAS" />
            </div>
            <div>
              <label className={LABEL}>NIT *</label>
              <input className={FIELD} value={f.nit ?? ""} onChange={(e) => set({ nit: e.target.value })} placeholder="900123456" />
            </div>
            <div>
              <label className={LABEL}>Dígito de verificación</label>
              <input className={FIELD} maxLength={1} value={f.dv ?? ""} onChange={(e) => set({ dv: e.target.value })} placeholder="7" />
            </div>
            <div className="sm:col-span-2">
              <label className={LABEL}>Dirección</label>
              <input className={FIELD} value={f.direccion ?? ""} onChange={(e) => set({ direccion: e.target.value })} placeholder="Calle 10 # 20-30, Yopal" />
            </div>
            <div>
              <label className={LABEL}>Teléfono</label>
              <input className={FIELD} value={f.telefono ?? ""} onChange={(e) => set({ telefono: e.target.value })} placeholder="8 635 1100" />
            </div>
            <div>
              <label className={LABEL}>Correo</label>
              <input className={FIELD} value={f.email ?? ""} onChange={(e) => set({ email: e.target.value })} placeholder="facturacion@ferreteria.com" />
            </div>

            <div className="sm:col-span-2">
              <label className={LABEL}>Logo</label>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex h-16 w-32 items-center justify-center rounded-lg border border-dashed border-border-default bg-canvas">
                  {f.logoUrl
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={f.logoUrl} alt="Logo" className="max-h-14 max-w-[7rem] object-contain" />
                    : <span className="text-[12px] text-text-tertiary">Sin logo</span>}
                </div>
                <label className="cursor-pointer rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary hover:bg-surface-2">
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) cargarLogo(file); }} />
                  Elegir imagen
                </label>
                {f.logoUrl && (
                  <button type="button" onClick={() => set({ logoUrl: "" })} className="text-[13px] font-semibold text-error-text hover:underline">Quitar</button>
                )}
                <span className="text-[12px] text-text-tertiary">PNG o JPG de menos de 200 KB. Se imprime en la tirilla y en la factura carta.</span>
              </div>
            </div>
          </div>
        </Card>

        <Card title="Operación" icon="wallet">
          <div className="grid grid-cols-1 gap-4 p-2 sm:grid-cols-3">
            <div>
              <label className={LABEL}>Redondeo del efectivo</label>
              <select className={FIELD} value={String(f.redondeoCop ?? 0)} onChange={(e) => set({ redondeoCop: Number(e.target.value) })}>
                <option value="0">Sin redondeo</option>
                <option value="50">Al múltiplo de $50</option>
                <option value="100">Al múltiplo de $100</option>
                <option value="500">Al múltiplo de $500</option>
              </select>
              <p className="mt-1 text-[12px] text-text-tertiary">Ajusta el faltante al peso cuando no hay moneda para dar el cambio.</p>
            </div>
            <div>
              <label className={LABEL}>Báscula (etiquetas con peso)</label>
              <select className={FIELD} value={f.basculaActiva ? "1" : "0"} onChange={(e) => set({ basculaActiva: e.target.value === "1" })}>
                <option value="0">Desactivada</option>
                <option value="1">Activada</option>
              </select>
              <p className="mt-1 text-[12px] text-text-tertiary">Lee el peso embebido en el código EAN-13 de la balanza.</p>
            </div>
            {f.basculaActiva && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={LABEL}>Prefijo</label>
                  <input className={FIELD} value={f.basculaPrefijo ?? "20"} onChange={(e) => set({ basculaPrefijo: e.target.value })} />
                </div>
                <div>
                  <label className={LABEL}>Divisor</label>
                  <input className={FIELD} type="number" min="1" value={f.basculaDivisorPeso ?? 1000} onChange={(e) => set({ basculaDivisorPeso: Number(e.target.value) })} />
                </div>
              </div>
            )}
          </div>
        </Card>

        <div className="flex items-center gap-3">
          <button type="submit" disabled={busy} className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50">
            {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Guardar
          </button>
          {msg && (
            <span className={`flex items-center gap-1.5 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
              <Icon name={msg.ok ? "check" : "alert-circle"} size={14} /> {msg.text}
            </span>
          )}
        </div>
        <p className="text-[12px] text-text-tertiary">
          La configuración de DIAN (proveedor, ambiente y certificados) no se edita aquí: se define en el despliegue y sus
          claves no pasan por el navegador.
        </p>
      </form>
    </>
  );
}

type TurnoArqueo = TurnoHist & {
  totalContado: string | number | null; totalTeorico: string | number | null;
  cajero: { nombre: string; email?: string };
};

/**
 * Control de arqueos. El cierre ciego ya calcula y guarda la diferencia de cada
 * turno; lo que faltaba era el reporte que la hace útil: qué cajas cerraron
 * descuadradas, de quién y con qué frecuencia. Un faltante aislado es un error
 * de vueltas; el mismo cajero descuadrando todas las semanas es otra cosa.
 */
function ArqueoView({ pathname }: { pathname: string }) {
  const { data, err } = useFetch<TurnoArqueo[]>("/gestion/turnos-caja");
  const [soloDescuadres, setSoloDescuadres] = useState(false);

  const cerrados = (data ?? []).filter((t) => t.estado === "CERRADO" && t.diferencia !== null);
  const visibles = soloDescuadres ? cerrados.filter((t) => Number(t.diferencia) !== 0) : cerrados;

  const faltantes = cerrados.filter((t) => Number(t.diferencia) < 0);
  const sobrantes = cerrados.filter((t) => Number(t.diferencia) > 0);
  const sumaFaltante = faltantes.reduce((a, t) => a + Number(t.diferencia), 0);
  const sumaSobrante = sobrantes.reduce((a, t) => a + Number(t.diferencia), 0);

  // Un sobrante NO compensa un faltante: son dos errores distintos, así que el
  // acumulado por cajero se muestra junto al conteo de cada tipo.
  const porCajero = Object.values(
    cerrados.reduce<Record<string, { cajero: string; cierres: number; descuadres: number; faltante: number; sobrante: number }>>((acc, t) => {
      const k = t.cajero.nombre || t.cajero.email || "—";
      const e = (acc[k] ??= { cajero: k, cierres: 0, descuadres: 0, faltante: 0, sobrante: 0 });
      const d = Number(t.diferencia);
      e.cierres++;
      if (d !== 0) e.descuadres++;
      if (d < 0) e.faltante += d;
      if (d > 0) e.sobrante += d;
      return acc;
    }, {}),
  ).sort((a, b) => a.faltante - b.faltante);

  const fecha = (s: string | null) => (s ? new Date(s).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }) : "—");

  return (
    <>
      <PageHead pathname={pathname} actions={
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border-default px-3 py-1.5 text-[13px] font-semibold text-text-secondary">
          <input type="checkbox" checked={soloDescuadres} onChange={(e) => setSoloDescuadres(e.target.checked)} />
          Solo descuadrados
        </label>
      } />
      {err && <ErrorBox />}
      {!data ? <Loading /> : (
        <>
          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat icon="lock" label="Cierres registrados" value={num(cerrados.length)} tone="brand" />
            <Stat icon="check" label="Cuadrados" value={num(cerrados.length - faltantes.length - sobrantes.length)} tone="success" />
            <Stat icon="alert-triangle" label={`Faltantes (${num(faltantes.length)})`} value={money(sumaFaltante)} tone="warning" />
            <Stat icon="trending-up" label={`Sobrantes (${num(sobrantes.length)})`} value={money(sumaSobrante)} tone="accent" />
          </section>

          <Card title="Por cajero" icon="users" right={
            <BotonExportar nombre="arqueos-por-cajero.csv" cols={["cajero", "cierres", "descuadres", "faltante", "sobrante"]} filas={porCajero.map((c) => [c.cajero, c.cierres, c.descuadres, c.faltante, c.sobrante])} />
          }>
            {porCajero.length === 0 ? <Empty text="Todavía no hay turnos cerrados." /> : (
              <Table
                cols={[{ key: "cajero", label: "Cajero" }, { key: "cierres", label: "Cierres", align: "right" }, { key: "desc", label: "Descuadres", align: "right" }, { key: "falt", label: "Faltante", align: "right" }, { key: "sobr", label: "Sobrante", align: "right" }]}
                rows={porCajero.map((c) => ({
                  cajero: <span className="font-semibold text-text-primary">{c.cajero}</span>,
                  cierres: num(c.cierres),
                  desc: c.descuadres === 0
                    ? <span className="text-success-text">0</span>
                    : <span className="font-semibold text-warning-text">{num(c.descuadres)} de {num(c.cierres)}</span>,
                  falt: c.faltante < 0 ? <span className="font-semibold text-error-text">{money(c.faltante)}</span> : <span className="text-text-tertiary">—</span>,
                  sobr: c.sobrante > 0 ? <span className="text-warning-text">{money(c.sobrante)}</span> : <span className="text-text-tertiary">—</span>,
                }))}
              />
            )}
          </Card>

          <Card title={soloDescuadres ? "Cierres descuadrados" : "Todos los cierres"} icon="calculator" right={
            <BotonExportar
              nombre="arqueos.csv"
              cols={["caja", "sede", "cajero", "apertura", "cierre", "fondo_inicial", "teorico", "contado", "diferencia"]}
              filas={visibles.map((t) => [t.caja.nombre, t.caja.bodega.nombre, t.cajero.nombre, fecha(t.abiertoEn), fecha(t.cerradoEn), String(t.fondoInicial), String(t.totalTeorico ?? ""), String(t.totalContado ?? ""), String(t.diferencia ?? "")])}
            />
          }>
            {visibles.length === 0 ? <Empty text={soloDescuadres ? "Ningún cierre quedó descuadrado. 👌" : "Todavía no hay turnos cerrados."} /> : (
              <Table
                cols={[
                  { key: "caja", label: "Caja" }, { key: "cajero", label: "Cajero" }, { key: "cierre", label: "Cerrado" },
                  { key: "teorico", label: "Teórico", align: "right" }, { key: "contado", label: "Contado", align: "right" },
                  { key: "dif", label: "Diferencia", align: "right" },
                ]}
                rows={visibles.map((t) => {
                  const d = Number(t.diferencia);
                  return {
                    caja: <div><span className="font-semibold text-text-primary">{t.caja.nombre}</span><span className="block text-[11px] text-text-tertiary">{t.caja.bodega.nombre}</span></div>,
                    cajero: t.cajero.nombre,
                    cierre: fecha(t.cerradoEn),
                    teorico: money(t.totalTeorico ?? 0),
                    contado: money(t.totalContado ?? 0),
                    dif: d === 0
                      ? <span className="text-success-text">Cuadra</span>
                      : <span className={`font-bold ${d < 0 ? "text-error-text" : "text-warning-text"}`}>{d > 0 ? "+" : ""}{money(d)}</span>,
                  };
                })}
              />
            )}
          </Card>
        </>
      )}
    </>
  );
}

const CATEGORIAS_SANGRIA = ["Consignación banco", "Pago a proveedor", "Gasto menor", "Traslado a otra caja", "Otro"];

type TurnoAbierto = { id: string; fondoInicial: string | number; caja: { nombre: string; bodega: { nombre: string } } };
type EfectivoTurno = {
  fondoInicial: string; ventasEfectivo: string;
  recaudoCartera: string; sangrias: string; devoluciones: string; disponible: string;
};

/**
 * Formulario de sangría. Vive aquí y en el POS: el retiro lo hace quien tiene
 * el turno abierto, y sin registrarlo el arqueo se lo cobra como faltante.
 */
function SangriaForm({ turno, onHecho }: { turno: TurnoAbierto; onHecho: () => void }) {
  const { authFetch } = useAuth();
  const api = useApi();
  const [efectivo, setEfectivo] = useState<EfectivoTurno | null>(null);
  const [monto, setMonto] = useState("");
  const [categoria, setCategoria] = useState(CATEGORIAS_SANGRIA[0]!);
  const [justificacion, setJustificacion] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(() => {
    void api<EfectivoTurno>(`/cajas/turnos/${turno.id}/efectivo`).then(setEfectivo).catch(() => setEfectivo(null));
  }, [api, turno.id]);
  useEffect(cargar, [cargar]);

  async function guardar() {
    setErr(""); setOk(""); setGuardando(true);
    try {
      const res = await authFetch(`/cajas/turnos/${turno.id}/sangrias`, {
        method: "POST",
        body: JSON.stringify({ monto: Number(monto), categoria, justificacion }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.message ?? "No se pudo registrar la sangría");
      setOk(`Retiro de ${money(json.monto)} registrado. Quedan ${money(json.disponibleRestante)} en la caja.`);
      setMonto(""); setJustificacion("");
      cargar(); onHecho();
    } catch (e) {
      setErr(String((e as Error).message));
    } finally { setGuardando(false); }
  }

  return (
    <Card title="Registrar salida de efectivo" icon="dollar-sign" right={
      <span className="text-[12px] text-text-tertiary">{turno.caja.nombre} · {turno.caja.bodega.nombre}</span>
    }>
      {efectivo && (
        <div className="mb-3 grid grid-cols-2 gap-2 rounded-lg bg-surface-2 p-3 text-[13px] sm:grid-cols-3">
          <div><span className="text-text-tertiary">Base</span><div className="font-semibold text-text-primary">{money(efectivo.fondoInicial)}</div></div>
          <div><span className="text-text-tertiary">Ventas efectivo</span><div className="font-semibold text-text-primary">{money(efectivo.ventasEfectivo)}</div></div>
          <div><span className="text-text-tertiary">Cartera cobrada</span><div className="font-semibold text-text-primary">{money(efectivo.recaudoCartera)}</div></div>
          <div><span className="text-text-tertiary">Sangrías</span><div className="font-semibold text-warning-text">− {money(efectivo.sangrias)}</div></div>
          <div><span className="text-text-tertiary">Devoluciones</span><div className="font-semibold text-warning-text">− {money(efectivo.devoluciones)}</div></div>
          <div><span className="text-text-tertiary">Hay en caja</span><div className="text-[14px] font-bold text-brand">{money(efectivo.disponible)}</div></div>
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label className={LABEL}>Monto a retirar</label>
          <input className={FIELD} inputMode="decimal" value={monto} onChange={(e) => setMonto(e.target.value)} placeholder="0" />
        </div>
        <div>
          <label className={LABEL}>Categoría</label>
          <select className={FIELD} value={categoria} onChange={(e) => setCategoria(e.target.value)}>
            {CATEGORIAS_SANGRIA.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div>
          <label className={LABEL}>Justificación / soporte</label>
          <input className={FIELD} value={justificacion} onChange={(e) => setJustificacion(e.target.value)} placeholder="Ej: consignación Bancolombia 4471" />
        </div>
      </div>
      {err && <div className="mt-3 rounded-lg bg-error-soft px-3 py-2 text-[13px] font-semibold text-error-text">{err}</div>}
      {ok && <div className="mt-3 rounded-lg bg-success-soft px-3 py-2 text-[13px] font-semibold text-success-text">{ok}</div>}
      <div className="mt-3 flex justify-end">
        <button
          onClick={() => void guardar()}
          disabled={guardando || !(Number(monto) > 0) || !justificacion.trim()}
          className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
        >
          {guardando ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="dollar-sign" size={14} />} Registrar retiro
        </button>
      </div>
    </Card>
  );
}

function SangriasView({ pathname }: { pathname: string }) {
  type S = { id: string; monto: string | number; categoria: string; justificacion: string; creadoEn: string; turnoCaja: { caja: { nombre: string } } };
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<S[]>("/gestion/sangrias", reload);
  const { data: turno } = useFetch<TurnoAbierto | null>("/cajas/turno-actual", reload);

  return (
    <>
      <PageHead pathname={pathname} />
      {err && <ErrorBox />}
      {turno ? (
        <SangriaForm turno={turno} onHecho={() => setReload((r) => r + 1)} />
      ) : (
        <Card title="Registrar salida de efectivo" icon="dollar-sign">
          <div className="px-3 py-6 text-[14px] text-text-secondary">
            No tienes un turno de caja abierto. Las sangrías salen del efectivo de un turno:
            ábrelo desde el <b>POS</b> para poder registrar un retiro.
          </div>
        </Card>
      )}
      <Card title="Sangrías (salidas de efectivo)" icon="dollar-sign">
        {!data ? <Loading /> : data.length === 0 ? <Empty text="Sin retiros registrados." /> : (
          <Table
            cols={[{ key: "fecha", label: "Fecha" }, { key: "caja", label: "Caja" }, { key: "categoria", label: "Categoría" }, { key: "just", label: "Justificación" }, { key: "monto", label: "Monto", align: "right" }]}
            rows={data.map((s) => ({
              fecha: new Date(s.creadoEn).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }),
              caja: s.turnoCaja.caja.nombre,
              categoria: s.categoria,
              just: s.justificacion,
              monto: <span className="font-semibold text-warning-text">− {money(s.monto)}</span>,
            }))}
          />
        )}
      </Card>
    </>
  );
}

/** Tablero de documentos que la DIAN aún no aceptó (contingencia) + reintento. */
function ContingenciaView({ pathname }: { pathname: string }) {
  type Doc = {
    id: string; tipo: string; estado: string; numeroCompleto: string | null;
    intentos: number; proximoIntentoEn: string | null; mensajeError: string | null;
    horasSinLegalizar: number; vencido: boolean; creadoEn: string;
  };
  type Pend = { total: number; vencidos: number; limiteHoras: number; documentos: Doc[] };
  const { authFetch } = useAuth();
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<Pend>("/facturacion/pendientes", reload);
  const [ocupado, setOcupado] = useState("");

  async function reintentar(id?: string) {
    setOcupado(id ?? "todo");
    try {
      await authFetch(id ? `/facturacion/pendientes/${id}/reintentar` : "/facturacion/pendientes/reintentar-todo", { method: "POST" });
      setReload((r) => r + 1);
    } finally { setOcupado(""); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => void reintentar()} disabled={ocupado !== ""} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50">
          {ocupado === "todo" ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="clipboard-list" size={14} />} Reintentar todo
        </button>
      } />
      {err && <ErrorBox />}
      {data && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat icon="shield-alert" label="Sin legalizar" value={num(data.total)} tone={data.total ? "warning" : "success"} />
          <Stat icon="alert-triangle" label={`Vencidos (+${data.limiteHoras}h)`} value={num(data.vencidos)} tone={data.vencidos ? "warning" : "success"} />
          <Stat icon="check" label="Reintento automático" value="Activo" tone="success" />
        </section>
      )}
      <Card title="Documentos pendientes ante la DIAN" icon="shield-alert">
        {!data ? <Loading /> : data.documentos.length === 0 ? (
          <Empty text="Todos los documentos están legalizados ante la DIAN." />
        ) : (
          <Table
            cols={[
              { key: "num", label: "Documento" }, { key: "tipo", label: "Tipo" }, { key: "estado", label: "Estado", badge: true },
              { key: "horas", label: "Sin legalizar", align: "right" }, { key: "intentos", label: "Intentos", align: "right" },
              { key: "prox", label: "Próximo intento" }, { key: "error", label: "Último error" }, { key: "acc", label: "", align: "right" },
            ]}
            rows={data.documentos.map((d) => ({
              num: <span className="font-semibold text-text-primary">{d.numeroCompleto ?? "—"}</span>,
              tipo: d.tipo.replace(/_/g, " ").toLowerCase(),
              estado: d.estado.replace(/_/g, " "),
              horas: <span className={d.vencido ? "font-semibold text-error-text" : ""}>{d.horasSinLegalizar}h</span>,
              intentos: num(d.intentos),
              prox: d.proximoIntentoEn ? new Date(d.proximoIntentoEn).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }) : "ahora",
              error: d.mensajeError ? <span className="text-[12px] text-text-tertiary">{d.mensajeError.slice(0, 60)}</span> : "—",
              acc: (
                <button onClick={() => void reintentar(d.id)} disabled={ocupado !== ""} className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand hover:underline disabled:opacity-50">
                  {ocupado === d.id ? <Icon name="loader" size={13} className="animate-spin" /> : <Icon name="clipboard-list" size={13} />} Reintentar
                </button>
              ),
            }))}
          />
        )}
      </Card>
      <p className="px-1 text-[12px] text-text-tertiary">
        La DIAN exige legalizar los documentos emitidos en contingencia dentro de las 48 horas.
        El sistema reintenta solo, con espera creciente entre intentos; este tablero es para vigilar y forzar.
      </p>
    </>
  );
}

const TIPOS_DOC_FISCAL = [
  { v: "FACTURA_VENTA", label: "Factura de venta" },
  { v: "NOTA_CREDITO", label: "Nota crédito" },
  { v: "NOTA_DEBITO", label: "Nota débito" },
  { v: "DOCUMENTO_SOPORTE", label: "Documento soporte" },
];

function ResolucionesView({ pathname }: { pathname: string }) {
  type R = { id: string; tipoDocumento: string; prefijo: string; numeroInicial: number; numeroFinal: number; numeroActual: number; resolucionDian: string; vigenteDesde: string; vigenteHasta: string; activa: boolean; puntoVenta: string | null };
  const { authFetch, can } = useAuth();
  const [reload, setReload] = useState(0);
  const { data, err } = useFetch<R[]>("/gestion/resoluciones", reload);
  const admin = can(PERM.CONFIG_MANAGE);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [form, setForm] = useState({
    tipoDocumento: "FACTURA_VENTA", prefijo: "", resolucionDian: "",
    numeroInicial: "1", numeroFinal: "", numeroActual: "",
    vigenteDesde: new Date().toISOString().slice(0, 10), vigenteHasta: "", puntoVenta: "",
  });
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null); setGuardando(true);
    try {
      const res = await authFetch("/gestion/resoluciones", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tipoDocumento: form.tipoDocumento,
          prefijo: form.prefijo.trim().toUpperCase(),
          resolucionDian: form.resolucionDian.trim(),
          numeroInicial: Number(form.numeroInicial),
          numeroFinal: Number(form.numeroFinal),
          ...(form.numeroActual ? { numeroActual: Number(form.numeroActual) } : {}),
          vigenteDesde: form.vigenteDesde,
          vigenteHasta: form.vigenteHasta,
          ...(form.puntoVenta.trim() ? { puntoVenta: form.puntoVenta.trim() } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(Array.isArray(body.message) ? body.message[0] : body.message);
      setOpen(false);
      setForm((f) => ({ ...f, prefijo: "", resolucionDian: "", numeroFinal: "", numeroActual: "", vigenteHasta: "", puntoVenta: "" }));
      setReload((r) => r + 1);
    } catch (e2) {
      setMsg(e2 instanceof Error ? e2.message : "No se pudo crear la resolución.");
    } finally { setGuardando(false); }
  }

  async function alternar(r: R) {
    await authFetch(`/gestion/resoluciones/${r.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activa: !r.activa }),
    });
    setReload((x) => x + 1);
  }

  return (
    <>
      <PageHead pathname={pathname} actions={admin && (
        <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cancelar" : "Nueva resolución"}
        </button>
      )} />
      {err && <ErrorBox />}

      {data && data.length === 0 && (
        <div className="flex items-start gap-2 rounded-lg bg-warning-soft px-4 py-3 text-[14px] text-warning-text">
          <Icon name="alert-triangle" size={17} className="mt-0.5 shrink-0" />
          <div>
            <span className="font-semibold">Todavía no puedes facturar.</span> Sin una resolución de
            numeración activa el sistema no puede emitir facturas. Carga la que te autorizó la DIAN.
          </div>
        </div>
      )}

      {open && admin && (
        <SheetCard onClose={() => setOpen(false)} title="Nueva resolución de numeración" icon="file-signature">
          <form onSubmit={crear} className="grid gap-3 p-2 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className={LABEL}>Tipo de documento</label>
              <select className={FIELD} value={form.tipoDocumento} onChange={(e) => set("tipoDocumento", e.target.value)}>
                {TIPOS_DOC_FISCAL.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label className={LABEL}>Prefijo</label>
              <input className={FIELD} value={form.prefijo} onChange={(e) => set("prefijo", e.target.value)} placeholder="FE" required />
            </div>
            <div>
              <label className={LABEL}>N° de resolución DIAN</label>
              <input className={FIELD} value={form.resolucionDian} onChange={(e) => set("resolucionDian", e.target.value)} placeholder="18764000001234" required />
            </div>
            <div>
              <label className={LABEL}>Desde el número</label>
              <input className={FIELD} type="number" min={1} value={form.numeroInicial} onChange={(e) => set("numeroInicial", e.target.value)} required />
            </div>
            <div>
              <label className={LABEL}>Hasta el número</label>
              <input className={FIELD} type="number" min={1} value={form.numeroFinal} onChange={(e) => set("numeroFinal", e.target.value)} required />
            </div>
            <div>
              <label className={LABEL}>Último número usado (opcional)</label>
              <input className={FIELD} type="number" min={0} value={form.numeroActual} onChange={(e) => set("numeroActual", e.target.value)} placeholder="solo si migras de otro sistema" />
            </div>
            <div>
              <label className={LABEL}>Vigente desde</label>
              <input className={FIELD} type="date" value={form.vigenteDesde} onChange={(e) => set("vigenteDesde", e.target.value)} required />
            </div>
            <div>
              <label className={LABEL}>Vigente hasta</label>
              <input className={FIELD} type="date" value={form.vigenteHasta} onChange={(e) => set("vigenteHasta", e.target.value)} required />
            </div>
            <div>
              <label className={LABEL}>Punto de venta / sede (opcional)</label>
              <input className={FIELD} value={form.puntoVenta} onChange={(e) => set("puntoVenta", e.target.value)} />
            </div>
            {msg && <div className="rounded-lg bg-error-soft px-3 py-2 text-[12.5px] text-error-text sm:col-span-2 lg:col-span-3">{msg}</div>}
            <div className="sm:col-span-2 lg:col-span-3">
              <button type="submit" disabled={guardando} className="rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
                {guardando ? "Guardando…" : "Crear resolución"}
              </button>
            </div>
          </form>
        </SheetCard>
      )}

      <Card title="Resoluciones de numeración DIAN" icon="scroll-text">
        {!data ? <Loading /> : data.length === 0 ? <Empty text="Sin resoluciones cargadas." /> : (
          <Table
            cols={[{ key: "res", label: "Resolución" }, { key: "tipo", label: "Documento" }, { key: "prefijo", label: "Prefijo" }, { key: "rango", label: "Rango" }, { key: "actual", label: "Consumido", align: "right" }, { key: "vence", label: "Vigente hasta" }, { key: "estado", label: "Estado", badge: true }, ...(admin ? [{ key: "acc", label: "" }] : [])]}
            rows={data.map((r) => ({
              res: <span className="font-semibold text-text-primary">{r.resolucionDian}</span>,
              tipo: TIPOS_DOC_FISCAL.find((t) => t.v === r.tipoDocumento)?.label ?? r.tipoDocumento,
              prefijo: r.prefijo,
              rango: `${num(r.numeroInicial)} – ${num(r.numeroFinal)}`,
              actual: num(r.numeroActual),
              vence: new Date(r.vigenteHasta).toLocaleDateString("es-CO"),
              estado: r.activa ? "Activa" : "Inactiva",
              ...(admin ? {
                acc: (
                  <button onClick={() => void alternar(r)} className="text-[13px] font-semibold text-brand hover:underline">
                    {r.activa ? "Desactivar" : "Activar"}
                  </button>
                ),
              } : {}),
            }))}
          />
        )}
      </Card>
    </>
  );
}

type ListaPrecioLite = { id: string; nombre: string; esDefault: boolean; _count: { precios: number } };

function ListasPrecioView({ pathname }: { pathname: string }) {
  const { data, err } = useFetch<ListaPrecioLite[]>("/gestion/listas-precio");
  const [sel, setSel] = useState<ListaPrecioLite | null>(null);
  return (
    <>
      <PageHead pathname={pathname} />
      {err && <ErrorBox />}
      <Card title="Listas de precios" icon="list-tree">
        {!data ? <Loading /> : (
          <Table
            cols={[{ key: "lista", label: "Lista" }, { key: "default", label: "Por defecto", badge: true }, { key: "productos", label: "Precios cargados", align: "right" }, { key: "ver", label: "", align: "right" }]}
            onRow={(_, i) => setSel(data[i])}
            rows={data.map((l) => ({
              lista: <span className="font-semibold text-text-primary">{l.nombre}</span>,
              default: l.esDefault ? "Sí" : "—",
              productos: num(l._count.precios),
              ver: <span className="inline-flex items-center gap-1 rounded-md bg-brand-soft px-2.5 py-1 text-[13px] font-semibold text-brand transition-colors group-hover:bg-brand group-hover:text-white">Ver precios <Icon name="chevron-right" size={13} /></span>,
            }))}
          />
        )}
      </Card>
      {sel && <PreciosListaModal lista={sel} onClose={() => setSel(null)} />}
    </>
  );
}

function PreciosListaModal({ lista, onClose }: { lista: ListaPrecioLite; onClose: () => void }) {
  type PP = { id: string; precio: string | number; producto: { sku: string; nombre: string; precioVenta: string | number }; udm: { codigo: string; nombre: string } };
  const api = useApi();
  const [data, setData] = useState<PP[] | null | undefined>(undefined);
  const [q, setQ] = useState("");

  useEffect(() => {
    void api<PP[]>(`/gestion/listas-precio/${lista.id}/precios`).then(setData).catch(() => setData(null));
  }, [api, lista.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtradas = (data ?? []).filter((p) => {
    const t = q.trim().toLowerCase();
    return !t || p.producto.nombre.toLowerCase().includes(t) || p.producto.sku.toLowerCase().includes(t);
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
          <h3 className="flex min-w-0 items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="list-tree" size={16} className="text-brand" />
            <span className="truncate">Precios · {lista.nombre}</span>
            {lista.esDefault && <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[12px] font-semibold text-brand">Por defecto</span>}
          </h3>
          <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <div className="border-b border-border-subtle px-4 py-2.5">
          <div className="flex items-center gap-2 rounded-lg border border-border-default bg-surface px-2.5 py-1.5">
            <Icon name="search" size={15} className="text-text-tertiary" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Buscar producto o SKU…"
              className="w-full bg-transparent text-[14px] outline-none placeholder:text-text-tertiary"
            />
          </div>
        </div>

        <div className="flex-1 overflow-auto p-2">
          {data === undefined ? <Loading /> : data === null ? <ErrorBox msg="No se pudieron cargar los precios." /> : (
            <Table
              cols={[{ key: "sku", label: "SKU" }, { key: "producto", label: "Producto" }, { key: "udm", label: "UDM" }, { key: "base", label: "Precio base", align: "right" }, { key: "precio", label: "Precio lista", align: "right" }, { key: "delta", label: "Δ vs base", align: "right" }]}
              rows={filtradas.map((p) => {
                const base = Number(p.producto.precioVenta);
                const pr = Number(p.precio);
                const pct = base > 0 ? ((pr - base) / base) * 100 : 0;
                const tone = pct > 0 ? "text-emerald-600" : pct < 0 ? "text-rose-600" : "text-text-tertiary";
                return {
                  sku: <span className="font-mono text-[13px] text-text-tertiary">{p.producto.sku}</span>,
                  producto: <span className="font-medium text-text-primary">{p.producto.nombre}</span>,
                  udm: p.udm.codigo,
                  base: <span className="text-text-tertiary">{money(p.producto.precioVenta)}</span>,
                  precio: <span className="font-semibold text-text-primary">{money(p.precio)}</span>,
                  delta: <span className={`font-medium ${tone}`}>{base > 0 ? `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%` : "—"}</span>,
                };
              })}
            />
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-subtle px-4 py-2.5 text-[13px] text-text-tertiary">
          <span>{data ? `${filtradas.length} de ${data.length} precio(s)` : "—"}</span>
          <span>Precio base = precio de mostrador del producto</span>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── router de módulos ───────────────────────── */

/* ───────────────────────── Ventas · Devoluciones / Notas crédito ───────────────────────── */

/** Lo que devuelve /gestion/facturas — el mismo tipo que usa la pantalla de Facturas. */
type FacturaLite = FacturaFila & { terceroId?: string | null };
type SerieVendida = { id: string; numeroSerie: string; estado: string; devolvible: boolean };
type LineaFactura = {
  id: string;
  cantidad: string | number;
  precioUnitario: string | number;
  subtotal: string | number;
  impuestos?: Array<{ valor: string | number }>;
  /** Los tres los calcula el backend en GET /ventas/:id (ver ventas.service). */
  yaDevuelto: number;
  maxDevolver: number;
  devolvible: boolean;
  motivoNoDevolvible?: string | null;
  producto: { nombre: string; sku: string; manejaSerie?: boolean; esKit?: boolean };
  lote?: { id: string; codigo: string } | null;
  series?: SerieVendida[];
};
type FacturaDetalle = {
  id: string;
  creadoEn: string;
  total: string | number;
  terceroId?: string | null;
  tercero: { id: string; nombre: string; documento: string | null } | null;
  documentoFiscal: FacturaFila["documentoFiscal"];
  pagos?: Array<{ metodo: string; monto: string | number }>;
  cxc?: { saldo: string | number } | null;
  lineas: LineaFactura[];
};
type DevolucionRow = { id: string; motivo: string | null; total: string; creadoEn: string; cliente: string; items: number; notaCredito: string | null; estadoDian: string | null };

/** «hace 4 días» — la antigüedad importa más que la fecha exacta al recibir una devolución. */
function haceCuanto(iso: string): string {
  const dias = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (dias <= 0) return "hoy";
  if (dias === 1) return "ayer";
  if (dias < 31) return `hace ${dias} días`;
  const meses = Math.floor(dias / 30);
  return meses === 1 ? "hace un mes" : `hace ${meses} meses`;
}

function comoPago(f: { pagos?: Array<{ metodo: string }>; cxc?: { saldo: string | number } | null }): { texto: string; tono: string } {
  const saldo = Number(f.cxc?.saldo ?? 0);
  if (saldo > 0) return { texto: `A crédito · debe ${money(saldo)}`, tono: "bg-warning-soft text-warning-text" };
  const pagos = f.pagos ?? [];
  if (pagos.length === 1) {
    const m = String(pagos[0].metodo).toLowerCase().replace(/_/g, " ");
    return { texto: `Pagada en ${m}`, tono: "bg-success-soft text-success-text" };
  }
  if (pagos.length > 1) return { texto: "Pagada en varios medios", tono: "bg-success-soft text-success-text" };
  return { texto: "Pagada", tono: "bg-success-soft text-success-text" };
}

const MOTIVOS = ["Avería", "Producto equivocado", "Garantía", "Sobró de la obra"];

const REEMBOLSOS = [
  { v: "EFECTIVO", label: "Efectivo", icono: "banknote", consecuencia: "Sale del cajón de tu turno abierto." },
  { v: "TRANSFERENCIA", label: "Transferencia", icono: "send", consecuencia: "Queda anotada como pendiente de girar." },
  { v: "DATAFONO", label: "Datáfono", icono: "wallet", consecuencia: "Reverso al mismo plástico con que pagó." },
  { v: "NINGUNO", label: "Cruce a cartera", icono: "hand-coins", consecuencia: "No sale plata: le baja el saldo al cliente." },
] as const;

type MetodoReembolso = (typeof REEMBOLSOS)[number]["v"];

const PERIODOS = [
  { v: "7", label: "Últimos 7 días" },
  { v: "30", label: "Últimos 30 días" },
  { v: "", label: "Todas" },
] as const;

function desdeISO(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() - dias);
  return d.toISOString().slice(0, 10);
}

/**
 * Devoluciones en DOS PANELES, al estilo del POS.
 *
 * La versión anterior era un formulario en dos tarjetas apiladas: al elegir la
 * factura, la factura DESAPARECÍA —no se veía de quién era, ni de cuándo, ni
 * cuánto había pagado— y el importe del reembolso solo se conocía después de
 * emitir la nota crédito. Aquí la izquierda es buscar y marcar, y la derecha es
 * la nota crédito viva: la plata, el turno y las consecuencias están siempre a
 * la vista, y emitir pasa por una confirmación (es un documento fiscal, no se
 * deshace).
 */
function DevolucionesView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();

  const [periodo, setPeriodo] = useState<string>("7");
  const [q, setQ] = useState("");
  const [facturas, setFacturas] = useState<FacturaLite[] | null>(null);
  const [devos, setDevos] = useState<DevolucionRow[] | null>(null);
  const [verHistorial, setVerHistorial] = useState(false);
  const [reload, setReload] = useState(0);

  const [sel, setSel] = useState<FacturaDetalle | null>(null);
  const [cargandoFactura, setCargandoFactura] = useState(false);
  const [cant, setCant] = useState<Record<string, string>>({});
  // Series que el cliente trae de vuelta, por línea de factura.
  const [seriesSel, setSeriesSel] = useState<Record<string, string[]>>({});
  const [motivo, setMotivo] = useState("");
  const [reembolso, setReembolso] = useState<MetodoReembolso>("EFECTIVO");
  const [confirmar, setConfirmar] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  /*
    La búsqueda va al SERVIDOR, no al listado ya cargado: la factura que trae el
    cliente puede ser de hace meses y no estar entre las últimas cargadas —
    filtrar en el cliente devolvía «ninguna coincide» para una factura que sí
    existe. Y cuando hay texto se busca en TODAS las fechas: quien busca un
    número no está pensando en el período.
  */
  const [qDebounced, setQDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const consulta = qDebounced
    ? `/gestion/facturas?q=${encodeURIComponent(qDebounced)}&limite=50`
    : periodo
      ? `/gestion/facturas?desde=${desdeISO(Number(periodo))}&limite=200`
      : "/gestion/facturas?limite=200";
  useEffect(() => { void api<FacturaLite[]>(consulta).then(setFacturas).catch(() => setFacturas([])); }, [api, consulta]);
  useEffect(() => { void api<DevolucionRow[]>("/devoluciones").then(setDevos).catch(() => setDevos([])); }, [api, reload]);

  // Turno de caja: si el reembolso es en efectivo y no hay turno abierto, hoy se
  // descubre al fallar el POST. Aquí se sabe antes de tocar nada.
  const { data: turno } = useFetch<TurnoAbierto | null>("/cajas/turno-actual", reload);
  const [efectivo, setEfectivo] = useState<EfectivoTurno | null>(null);
  useEffect(() => {
    if (!turno) { setEfectivo(null); return; }
    void api<EfectivoTurno>(`/cajas/turnos/${turno.id}/efectivo`).then(setEfectivo).catch(() => setEfectivo(null));
  }, [api, turno, reload]);

  async function elegir(f: FacturaLite) {
    setMsg(null); setCant({}); setSeriesSel({}); setCargandoFactura(true);
    try {
      setSel(await api<FacturaDetalle>(`/ventas/${f.id}`));
    } catch {
      setMsg({ ok: false, text: "No se pudo cargar la factura." });
    } finally {
      setCargandoFactura(false);
    }
  }

  function limpiar() {
    setSel(null); setCant({}); setSeriesSel({}); setMotivo(""); setConfirmar(false);
  }

  /** Nunca por encima de lo que queda pendiente en la línea. */
  function fijarCantidad(l: LineaFactura, valor: string) {
    if (valor === "") { setCant((s) => ({ ...s, [l.id]: "" })); return; }
    const n = Math.max(0, Math.min(Number(valor) || 0, l.maxDevolver));
    setCant((s) => ({ ...s, [l.id]: n ? String(n) : "" }));
  }

  function sumar(l: LineaFactura, paso: number) {
    fijarCantidad(l, String((Number(cant[l.id] ?? 0) || 0) + paso));
  }

  /** Marca/desmarca una serie: la cantidad de la línea es cuántas trae el cliente. */
  function toggleSerie(lineaId: string, serieId: string) {
    setSeriesSel((s) => {
      const actuales = s[lineaId] ?? [];
      const nuevas = actuales.includes(serieId) ? actuales.filter((x) => x !== serieId) : [...actuales, serieId];
      setCant((c) => ({ ...c, [lineaId]: nuevas.length ? String(nuevas.length) : "" }));
      return { ...s, [lineaId]: nuevas };
    });
  }

  function quitar(lineaId: string) {
    setCant((s) => ({ ...s, [lineaId]: "" }));
    setSeriesSel((s) => ({ ...s, [lineaId]: [] }));
  }

  /*
    El importe se calcula igual que en el backend (devoluciones.service): la
    fracción devuelta de la línea sobre su subtotal y sus impuestos. Por eso el
    total de la derecha es el que se va a emitir, no una aproximación.
  */
  const enBorrador = (sel?.lineas ?? [])
    .map((l) => {
      const vendido = Number(l.cantidad) || 0;
      const dev = Number(cant[l.id] ?? 0) || 0;
      const fraccion = vendido > 0 ? dev / vendido : 0;
      const base = Number(l.subtotal) * fraccion;
      const iva = (l.impuestos ?? []).reduce((a, i) => a + Number(i.valor), 0) * fraccion;
      return { l, dev, base, iva, valor: base + iva };
    })
    .filter((x) => x.dev > 0);

  const totBase = enBorrador.reduce((a, x) => a + x.base, 0);
  const totIva = enBorrador.reduce((a, x) => a + x.iva, 0);
  const totDevolver = totBase + totIva;
  const unidades = enBorrador.reduce((a, x) => a + x.dev, 0);

  const disponible = Number(efectivo?.disponible ?? 0);
  const faltaTurno = reembolso === "EFECTIVO" && !turno;
  const noAlcanza = reembolso === "EFECTIVO" && !!turno && !!efectivo && totDevolver > disponible;
  const puedeEmitir = enBorrador.length > 0 && !faltaTurno && !noAlcanza;

  const pago = comoPago(sel ?? {});

  // Una factura anulada no se devuelve: se descarta aquí en vez de dejar que el
  // POST falle con «La factura está anulada» después de marcar los ítems.
  const filtradas = (facturas ?? []).filter((f) => f.estado !== "ANULADA");

  const otrasDelCliente = sel?.terceroId
    ? (facturas ?? []).filter((f) => f.terceroId === sel.terceroId && f.id !== sel.id && f.estado !== "ANULADA").slice(0, 3)
    : [];

  async function generar() {
    if (!sel) return;
    const lineas = enBorrador.map((x) => ({
      facturaLineaId: x.l.id,
      cantidad: x.dev,
      serieIds: seriesSel[x.l.id]?.length ? seriesSel[x.l.id] : undefined,
    }));
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/devoluciones", {
        method: "POST",
        body: JSON.stringify({ facturaId: sel.id, motivo: motivo || undefined, metodoReembolso: reembolso, lineas }),
      });
      // Ojo: aquí antes se leía el cuerpo DOS veces (`res.json()` y, si fallaba,
      // `res.text()`), y el segundo siempre reventaba con "body already read".
      if (!res.ok) throw new Error(await mensajeError(res));
      const d = await res.json();
      const nc = d.documentoFiscal ? `${d.documentoFiscal.prefijo}-${d.documentoFiscal.numero}` : "";
      const plata = Number(d.montoReembolso) > 0
        ? ` Se devolvieron ${money(d.montoReembolso)} por ${String(d.metodoReembolso).toLowerCase()}.`
        : " No salió dinero: se cruzó contra la cartera del cliente.";
      setMsg({ ok: true, text: `Nota crédito ${nc} generada (${money(d.total)}). Stock reingresado.${plata}` });
      limpiar();
      setReload((n) => n + 1);
    } catch (e) {
      setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` });
      setConfirmar(false);
    } finally { setBusy(false); }
  }

  return (
    <>
      <PageHead
        pathname={pathname}
        actions={
          <button
            onClick={() => setVerHistorial((v) => !v)}
            className="flex items-center gap-1.5 rounded-lg border border-border-default bg-surface px-3 py-1.5 text-[13px] font-semibold text-text-secondary hover:bg-surface-2"
          >
            <Icon name="file-text" size={14} />
            {verHistorial ? "Ocultar notas crédito" : `Notas crédito emitidas${devos ? ` (${num(devos.length)})` : ""}`}
          </button>
        }
      />
      {msg && (
        <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}
        </div>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
        {/* ── panel izquierdo: buscar y marcar ───────────────────────────── */}
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center gap-2.5 rounded-xl border border-border-default bg-surface px-4 py-3 shadow-sm">
            <Icon name="search" size={18} className="text-brand" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Escanea la factura, o busca por número, cliente o producto…"
              className="w-full bg-transparent text-[14px] outline-none placeholder:text-text-tertiary"
            />
            {q && (
              <button onClick={() => setQ("")} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={16} /></button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {qDebounced && (
              <span className="rounded-full bg-surface-2 px-3 py-1.5 text-[13px] font-semibold text-text-secondary">
                Buscando en todas las fechas
              </span>
            )}
            {PERIODOS.map((p) => (
              <button
                key={p.v}
                onClick={() => setPeriodo(p.v)}
                disabled={!!qDebounced}
                className={`rounded-full border px-3 py-1.5 text-[13px] font-semibold disabled:opacity-40 ${
                  periodo === p.v && !qDebounced ? "border-brand bg-brand-soft text-brand" : "border-border-default bg-surface text-text-secondary hover:border-border-strong"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {!sel ? (
            <Card title="Elige la factura del cliente" icon="receipt">
              {cargandoFactura || !facturas ? <Loading /> : filtradas.length === 0 ? (
                <Empty text={qDebounced ? `Ninguna factura coincide con «${qDebounced}».` : "No hay facturas en el período."} />
              ) : (
                <div className="max-h-[420px] overflow-auto">
                  <Table
                    cols={[{ key: "num", label: "Factura" }, { key: "cliente", label: "Cliente" }, { key: "fecha", label: "Fecha" }, { key: "total", label: "Total", align: "right" }, { key: "acc", label: "", align: "right" }]}
                    rows={filtradas.map((f) => ({
                      num: <span className="font-semibold text-text-primary">{numeroFactura(f)}</span>,
                      cliente: f.tercero?.nombre ?? "Consumidor final",
                      fecha: <span title={new Date(f.creadoEn).toLocaleString("es-CO")}>{haceCuanto(f.creadoEn)}</span>,
                      total: money(f.total),
                      acc: (
                        <button onClick={() => void elegir(f)} className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[13px] font-semibold text-white hover:bg-brand-hover">
                          <Icon name="repeat" size={13} /> Devolver
                        </button>
                      ),
                    }))}
                  />
                </div>
              )}
            </Card>
          ) : (
            <>
              <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
                <div className="flex items-center gap-3 border-b border-border-subtle px-4 py-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
                    <Icon name="receipt" size={17} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-bold text-text-primary">{numeroFactura(sel)}</span>
                      <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold ${pago.tono}`}>{pago.texto}</span>
                      <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[12px] font-semibold text-text-secondary">
                        {haceCuanto(sel.creadoEn)}
                      </span>
                    </div>
                    <p className="truncate text-[12px] text-text-tertiary">
                      {sel.tercero?.nombre ?? "Consumidor final"}
                      {sel.tercero?.documento ? ` · ${sel.tercero.documento}` : ""}
                      {` · ${new Date(sel.creadoEn).toLocaleDateString("es-CO")}`}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-[12px] text-text-tertiary">Total</p>
                    <p className="text-[15px] font-bold text-text-primary">{money(sel.total)}</p>
                  </div>
                  <button onClick={limpiar} title="Elegir otra factura" className="ml-1 flex h-8 w-8 items-center justify-center rounded-lg text-text-tertiary hover:bg-surface-2 hover:text-text-primary">
                    <Icon name="x" size={16} />
                  </button>
                </div>

                <div className="grid grid-cols-[minmax(0,1fr)_72px_92px_150px] gap-3 border-b border-border-subtle bg-canvas px-4 py-2 text-[12px] font-semibold uppercase tracking-wider text-text-tertiary">
                  <span>Ítem</span>
                  <span className="text-right">Vendido</span>
                  <span className="text-right">Devolvible</span>
                  <span className="text-right">Devolver</span>
                </div>

                {sel.lineas.map((l) => {
                  const conSeries = (l.series ?? []).length > 0;
                  const marcadas = seriesSel[l.id] ?? [];
                  const dev = Number(cant[l.id] ?? 0) || 0;
                  const enBorradorEsta = dev > 0;
                  return (
                    <div key={l.id} className={`border-b border-border-subtle last:border-0 ${enBorradorEsta ? "bg-brand-soft/40" : ""} ${l.devolvible ? "" : "opacity-70"}`}>
                      <div className="grid grid-cols-[minmax(0,1fr)_72px_92px_150px] items-center gap-3 px-4 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-[14px] font-semibold text-text-primary">{l.producto.nombre}</p>
                          <p className="truncate text-[12px] text-text-tertiary">
                            {l.producto.sku}
                            {l.lote ? ` · Lote ${l.lote.codigo}` : ""}
                            {` · ${money(l.precioUnitario)} c/u`}
                          </p>
                        </div>
                        <span className="text-right text-[14px] tabular-nums text-text-secondary">{num(l.cantidad)}</span>
                        <span className="text-right text-[13px]">
                          {l.devolvible ? (
                            <>
                              <span className="tabular-nums text-text-secondary">{num(l.maxDevolver)}</span>
                              {l.yaDevuelto > 0 && (
                                <span className="block text-[12px] font-semibold text-warning-text">{num(l.yaDevuelto)} ya devueltas</span>
                              )}
                            </>
                          ) : (
                            <span className="text-[12px] text-text-tertiary">{l.motivoNoDevolvible}</span>
                          )}
                        </span>
                        <div className="flex items-center justify-end gap-1.5">
                          {!l.devolvible ? (
                            <span className="text-[13px] text-text-tertiary">—</span>
                          ) : conSeries ? (
                            <span className="inline-flex items-center gap-1.5 rounded-md bg-brand-soft px-2 py-1 text-[13px] font-semibold text-brand">
                              <Icon name="layers" size={13} /> {marcadas.length} marcada{marcadas.length === 1 ? "" : "s"}
                            </span>
                          ) : (
                            <>
                              <button onClick={() => sumar(l, -1)} className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default text-text-secondary hover:bg-surface-2"><Icon name="minus" size={13} /></button>
                              <input
                                type="number" min="0" max={l.maxDevolver} step="any"
                                value={cant[l.id] ?? ""}
                                onChange={(e) => fijarCantidad(l, e.target.value)}
                                placeholder="0"
                                className="w-14 rounded-md border border-border-default bg-surface px-1 py-1 text-center text-[14px] font-semibold outline-none focus:border-border-focus"
                              />
                              <button onClick={() => sumar(l, 1)} className="flex h-7 w-7 items-center justify-center rounded-md border border-border-default text-text-secondary hover:bg-surface-2"><Icon name="plus" size={13} /></button>
                              <button onClick={() => fijarCantidad(l, String(l.maxDevolver))} className="rounded-md px-1.5 py-1 text-[12px] font-semibold text-brand hover:bg-brand-soft">Todo</button>
                            </>
                          )}
                        </div>
                      </div>

                      {conSeries && l.devolvible && (
                        <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2.5">
                          <span className="text-[12px] text-text-tertiary">Unidades que trae el cliente:</span>
                          {l.series!.map((s) => {
                            const activa = marcadas.includes(s.id);
                            const estado = s.estado.toLowerCase().replace(/_/g, " ");
                            return (
                              <button
                                key={s.id}
                                type="button"
                                disabled={!s.devolvible}
                                onClick={() => toggleSerie(l.id, s.id)}
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[12px] ${
                                  activa ? "border-brand bg-brand text-white" : "border-border-default bg-surface text-text-secondary hover:border-brand"
                                } disabled:cursor-not-allowed disabled:border-border-subtle disabled:bg-canvas disabled:text-text-tertiary`}
                              >
                                {activa && <Icon name="check" size={12} strokeWidth={3} />}
                                <span className={s.devolvible ? "" : "line-through"}>{s.numeroSerie}</span>
                                {/* El motivo se ESCRIBE: antes era un `title`, invisible en pantalla táctil. */}
                                {!s.devolvible && <span className="font-sans text-[11px] font-semibold text-warning-text">· {estado}</span>}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>

              {otrasDelCliente.length > 0 && (
                <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
                  <div className="border-b border-border-subtle px-4 py-2.5 text-[13px] font-semibold text-text-secondary">
                    Otras facturas de {sel.tercero?.nombre ?? "este cliente"}
                  </div>
                  {otrasDelCliente.map((f) => (
                    <button key={f.id} onClick={() => void elegir(f)} className="flex w-full items-center gap-3 border-b border-border-subtle px-4 py-2.5 text-left last:border-0 hover:bg-surface-2">
                      <span className="text-[14px] font-semibold text-text-primary">{numeroFactura(f)}</span>
                      <span className="flex-1 truncate text-[13px] text-text-tertiary">
                        {new Date(f.creadoEn).toLocaleDateString("es-CO")} · {haceCuanto(f.creadoEn)}
                      </span>
                      <span className="text-[14px] tabular-nums text-text-secondary">{money(f.total)}</span>
                      <Icon name="chevron-right" size={15} className="text-text-tertiary" />
                    </button>
                  ))}
                </section>
              )}
            </>
          )}
        </div>

        {/* ── panel derecho: la nota crédito viva ─────────────────────────── */}
        <aside className="flex flex-col gap-3 lg:sticky lg:top-0">
          <section className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
            <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-3">
              <Icon name="repeat" size={16} className="text-brand" />
              <h3 className="text-[14px] font-bold text-text-primary">Nota crédito · borrador</h3>
              <span className="ml-auto text-[12px] text-text-tertiary">
                {enBorrador.length === 0 ? "vacío" : `${enBorrador.length} ítem${enBorrador.length === 1 ? "" : "s"} · ${num(unidades)} und`}
              </span>
            </div>

            <div className="flex flex-col gap-3.5 p-4">
              {!sel ? (
                <p className="py-2 text-[13px] text-text-tertiary">
                  Busca la factura a la izquierda para empezar. Aquí irás viendo qué se devuelve, cuánta plata sale y de dónde.
                </p>
              ) : (
                <>
                  <div className="flex items-center gap-2 rounded-lg bg-canvas px-2.5 py-2">
                    <Icon name="contact" size={15} className="shrink-0 text-text-secondary" />
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-semibold text-text-primary">{sel.tercero?.nombre ?? "Consumidor final"}</p>
                      <p className="truncate text-[12px] text-text-tertiary">contra {numeroFactura(sel)}</p>
                    </div>
                  </div>

                  {enBorrador.length === 0 ? (
                    <p className="text-[13px] text-text-tertiary">Marca a la izquierda lo que trae el cliente.</p>
                  ) : (
                    <div className="flex flex-col">
                      {enBorrador.map((x) => (
                        <div key={x.l.id} className="flex items-start gap-2 border-b border-border-subtle py-2 last:border-0">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-semibold text-text-primary">{x.l.producto.nombre}</p>
                            <p className="truncate text-[12px] text-text-tertiary">
                              {num(x.dev)} × {money(x.l.precioUnitario)}
                              {x.l.lote ? ` · vuelve al lote ${x.l.lote.codigo}` : ""}
                              {seriesSel[x.l.id]?.length ? ` · ${(x.l.series ?? []).filter((s) => seriesSel[x.l.id].includes(s.id)).map((s) => s.numeroSerie).join(", ")}` : ""}
                            </p>
                          </div>
                          <span className="text-[14px] font-semibold tabular-nums text-text-primary">{money(x.valor)}</span>
                          <button onClick={() => quitar(x.l.id)} title="Quitar" className="mt-0.5 text-text-tertiary hover:text-error-text"><Icon name="x" size={13} /></button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-col gap-1">
                    <div className="flex justify-between text-[13px] text-text-secondary"><span>Base gravable</span><span className="tabular-nums">{money(totBase)}</span></div>
                    <div className="flex justify-between text-[13px] text-text-secondary"><span>Impuestos</span><span className="tabular-nums">{money(totIva)}</span></div>
                    <div className="mt-1 flex items-baseline justify-between border-t border-border-subtle pt-2">
                      <span className="text-[14px] font-bold text-text-primary">Se le devuelve</span>
                      <span className="text-[22px] font-bold tracking-tight text-text-primary">{money(totDevolver)}</span>
                    </div>
                  </div>

                  <div>
                    <label className={LABEL}>Motivo</label>
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {MOTIVOS.map((m) => (
                        <button
                          key={m}
                          onClick={() => setMotivo(motivo === m ? "" : m)}
                          className={`rounded-full border px-2.5 py-1 text-[13px] font-semibold ${
                            motivo === m ? "border-brand bg-brand-soft text-brand" : "border-border-default bg-surface text-text-secondary hover:border-border-strong"
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                    <input className={FIELD} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="…u otro motivo" />
                  </div>

                  <div>
                    <label className={LABEL}>¿Cómo se le devuelve la plata?</label>
                    <div className="flex flex-col gap-1.5">
                      {REEMBOLSOS.map((r) => (
                        <button
                          key={r.v}
                          onClick={() => setReembolso(r.v)}
                          className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 text-left ${
                            reembolso === r.v ? "border-brand bg-brand-soft/40" : "border-border-default bg-surface hover:border-border-strong"
                          }`}
                        >
                          <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${reembolso === r.v ? "border-[5px] border-brand" : "border-border-strong"}`} />
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5">
                              <Icon name={r.icono} size={12} className="text-text-secondary" />
                              <span className="text-[13px] font-semibold text-text-primary">{r.label}</span>
                            </span>
                            <span className="block text-[12px] leading-snug text-text-tertiary">{r.consecuencia}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Estado del turno: se comprueba ANTES, no al fallar el POST. */}
                  {reembolso === "EFECTIVO" && (
                    faltaTurno ? (
                      <div className="flex items-start gap-2 rounded-lg bg-error-soft px-2.5 py-2 text-[12px] leading-snug text-error-text">
                        <Icon name="alert-circle" size={15} className="mt-px shrink-0" />
                        No tienes un turno de caja abierto: ábrelo antes de devolver efectivo, o cruza la devolución contra la cartera del cliente.
                      </div>
                    ) : noAlcanza ? (
                      <div className="flex items-start gap-2 rounded-lg bg-warning-soft px-2.5 py-2 text-[12px] leading-snug text-warning-text">
                        <Icon name="alert-triangle" size={15} className="mt-px shrink-0" />
                        En el cajón hay {money(disponible)} y la devolución es de {money(totDevolver)}. Devuelve por otro medio o haz entrar efectivo primero.
                      </div>
                    ) : turno ? (
                      <div className="flex items-start gap-2 rounded-lg bg-success-soft px-2.5 py-2 text-[12px] leading-snug text-success-text">
                        <Icon name="check" size={15} className="mt-px shrink-0" />
                        Turno abierto en {turno.caja.nombre}
                        {efectivo ? ` · hay ${money(disponible)} en el cajón, quedarán ${money(disponible - totDevolver)}` : ""}.
                      </div>
                    ) : null
                  )}

                  <button
                    onClick={() => setConfirmar(true)}
                    disabled={!puedeEmitir}
                    className="flex items-center justify-center gap-2 rounded-lg bg-brand px-4 py-3 text-[14px] font-bold text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Icon name="repeat" size={15} />
                    {enBorrador.length === 0 ? "Revisar y emitir" : `Revisar y emitir · ${money(totDevolver)}`}
                  </button>
                  <p className="text-[12px] leading-snug text-text-tertiary">
                    Al emitir se manda la nota crédito a la DIAN y el stock vuelve al kardex. Verás un resumen antes de confirmar.
                  </p>
                </>
              )}
            </div>
          </section>
        </aside>
      </div>

      {verHistorial && (
        <Card title="Notas crédito emitidas" icon="file-text">
          {!devos ? <Loading /> : devos.length === 0 ? <Empty text="Aún no hay devoluciones." /> : (
            <Table
              cols={[{ key: "nc", label: "Nota crédito" }, { key: "cliente", label: "Cliente" }, { key: "items", label: "Ítems", align: "right" }, { key: "total", label: "Total", align: "right" }, { key: "motivo", label: "Motivo" }, { key: "fecha", label: "Fecha" }, { key: "dian", label: "DIAN", badge: true }]}
              rows={devos.map((d) => ({
                nc: <span className="font-semibold text-text-primary">{d.notaCredito ?? "—"}</span>,
                cliente: d.cliente,
                items: num(d.items),
                total: money(d.total),
                motivo: d.motivo ?? "—",
                fecha: new Date(d.creadoEn).toLocaleDateString("es-CO"),
                dian: d.estadoDian ? d.estadoDian.replace(/_/g, " ") : "—",
              }))}
            />
          )}
        </Card>
      )}

      {confirmar && sel && (
        <ConfirmarDevolucion
          factura={numeroFactura(sel)}
          cliente={sel.tercero?.nombre ?? "Consumidor final"}
          lineas={enBorrador.map((x) => ({
            nombre: x.l.producto.nombre,
            cantidad: num(x.dev),
            lote: x.l.lote?.codigo ?? null,
            series: (x.l.series ?? []).filter((s) => (seriesSel[x.l.id] ?? []).includes(s.id)).map((s) => s.numeroSerie),
          }))}
          unidades={num(unidades)}
          total={money(totDevolver)}
          metodo={reembolso}
          motivo={motivo}
          quedaEnCaja={turno && efectivo ? money(disponible - totDevolver) : null}
          caja={turno?.caja.nombre ?? null}
          busy={busy}
          onCancel={() => setConfirmar(false)}
          onConfirm={() => void generar()}
        />
      )}
    </>
  );
}

/**
 * Confirmación de la devolución.
 *
 * La nota crédito es un documento fiscal: una vez emitida solo se corrige con
 * otra. Antes se emitía de un solo clic y sin decir qué iba a pasar; aquí se
 * dice en plata: cuánto sale del cajón, qué vuelve a qué lote y qué serie se
 * libera.
 */
function ConfirmarDevolucion({
  factura, cliente, lineas, unidades, total, metodo, motivo, quedaEnCaja, caja, busy, onCancel, onConfirm,
}: {
  factura: string;
  cliente: string;
  lineas: Array<{ nombre: string; cantidad: string; lote: string | null; series: string[] }>;
  unidades: string;
  total: string;
  metodo: MetodoReembolso;
  motivo: string;
  quedaEnCaja: string | null;
  caja: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCancel(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const plata = metodo === "NINGUNO"
    ? `No sale dinero: se le baja ${total} al saldo del cliente.`
    : metodo === "EFECTIVO"
      ? `Salen ${total} en efectivo del cajón de tu turno${caja ? ` (${caja})` : ""}${quedaEnCaja ? `. Quedarán ${quedaEnCaja}` : ""}.`
      : `Se le devuelven ${total} por ${metodo.toLowerCase()}.`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onCancel}>
      <div className="w-full max-w-lg overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-border-subtle px-4 py-3">
          <Icon name="repeat" size={16} className="text-brand" />
          <h3 className="text-[14px] font-bold text-text-primary">Revisa antes de emitir</h3>
          <button onClick={onCancel} className="ml-auto text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <div className="flex flex-col gap-2 p-4">
          <p className="text-[14px] text-text-secondary">
            Devuelves <strong className="text-text-primary">{lineas.length} ítem{lineas.length === 1 ? "" : "s"} ({unidades} unidades)</strong> de{" "}
            <strong className="text-text-primary">{factura}</strong> · {cliente}
          </p>

          <div className="flex items-start gap-2.5 rounded-lg bg-surface-2 px-3 py-2.5">
            <Icon name="banknote" size={15} className="mt-0.5 shrink-0 text-text-secondary" />
            <p className="text-[13px] leading-snug text-text-secondary">{plata}</p>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg bg-surface-2 px-3 py-2.5">
            <Icon name="package-check" size={15} className="mt-0.5 shrink-0 text-text-secondary" />
            <div className="text-[13px] leading-snug text-text-secondary">
              {lineas.map((l, i) => (
                <p key={i}>
                  Vuelven <strong className="text-text-primary">{l.cantidad} × {l.nombre}</strong>
                  {l.lote ? ` al lote ${l.lote}` : ""}
                  {l.series.length ? ` · ${l.series.join(", ")} queda${l.series.length === 1 ? "" : "n"} otra vez disponible${l.series.length === 1 ? "" : "s"}` : ""}
                </p>
              ))}
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg bg-surface-2 px-3 py-2.5">
            <Icon name="file-spreadsheet" size={15} className="mt-0.5 shrink-0 text-text-secondary" />
            <p className="text-[13px] leading-snug text-text-secondary">
              Se emite la <strong className="text-text-primary">nota crédito a la DIAN</strong> contra {factura}
              {motivo ? `, con el motivo «${motivo}»` : " (sin motivo anotado)"}.
            </p>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg bg-warning-soft px-3 py-2.5">
            <Icon name="alert-triangle" size={15} className="mt-0.5 shrink-0 text-warning-text" />
            <p className="text-[13px] leading-snug text-warning-text">
              Esto no se deshace: la nota crédito es un documento fiscal. Para corregirla toca emitir otra.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 border-t border-border-subtle bg-canvas px-4 py-3">
          <span className="flex-1 text-[12px] text-text-tertiary">Esc para volver</span>
          <button onClick={onCancel} className="rounded-lg px-3.5 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
          <BotonAccion
            onClick={onConfirm}
            cargando={busy}
            textoCargando="Emitiendo…"
            icono="check"
            className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-60"
          >
            Emitir nota crédito
          </BotonAccion>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Ventas · Pedidos / encargos ─────────────────────────
 *
 * Un encargo es una PROMESA DE ENTREGA, no un documento de precio. Lo que el
 * mostrador necesita saber al abrir esta pantalla es «¿ya llegó lo que pidió el
 * cliente?» y «¿cuánto lleva esperando?»: la lista anterior —número, cliente,
 * ítems, fecha y estado— no contestaba ninguna de las dos.
 *
 * Ahora la fila trae el AVANCE de la entrega y, de lo que falta, si ya está en
 * bodega o sigue sin llegar. El backend lo calcula cruzando el pedido contra las
 * existencias y contra las órdenes de compra en curso, repartiendo el stock por
 * antigüedad del encargo (quien lleva más esperando se queda con lo que hay).
 */

type PedidoRow = {
  id: string; numero: string; cliente: string; documento: string | null; telefono: string | null;
  estado: string; creadoEn: string; dias: number;
  items: number; entregados: number; listos: number; faltantes: number;
  /** Números de OC emitidas/parciales que traen lo que falta. */
  enCompra: string[];
  /** Nombres y SKU de lo encargado, aplanados por el backend solo para buscar. */
  productos: string;
};

type LineaPedidoDetalle = {
  id: string; descripcion: string; sku: string; udm: string;
  cantidad: string; entregada: string; pendiente: string; disponible: string;
  estadoLinea: "ENTREGADA" | "LISTA" | "PARCIAL" | "FALTA" | "ANULADA";
  enCompra: string[];
};

type PedidoDetalle = {
  id: string; numero: string; estado: string; creadoEn: string;
  tercero: { id: string; nombre: string; documento: string; telefono: string | null; email: string | null } | null;
  resumen: {
    items: number; dias: number; entregados: number; listos: number; faltantes: number;
    enCompra: string[]; lineas: LineaPedidoDetalle[];
  };
};

const ESTADOS_PEDIDO: Record<string, { texto: string; clase: string }> = {
  ABIERTO: { texto: "Abierto", clase: "bg-warning-soft text-warning-text" },
  PARCIAL: { texto: "Parcial", clase: "bg-warning-soft text-warning-text" },
  COMPLETADO: { texto: "Entregado", clase: "bg-success-soft text-success-text" },
  ANULADO: { texto: "Anulado", clase: "bg-surface-2 text-text-secondary" },
};
const estadoPed = (e: string) => ESTADOS_PEDIDO[e] ?? { texto: e, clase: "bg-surface-2 text-text-secondary" };

/** A partir de aquí el encargo lleva demasiado tiempo esperando y hay que llamar. */
const DIAS_ENCARGO_VIEJO = 15;

const vivo = (p: { estado: string }) => p.estado === "ABIERTO" || p.estado === "PARCIAL";

/** Qué se puede hacer HOY con el encargo: entregar algo, o solo esperar. */
function tonoPedido(p: PedidoRow): "ok" | "falta" | "muerto" {
  if (!vivo(p)) return "muerto";
  return p.listos > 0 ? "ok" : "falta";
}

const CHIP_LINEA: Record<LineaPedidoDetalle["estadoLinea"], string> = {
  ANULADA: "bg-surface-2 text-text-tertiary",
  ENTREGADA: "bg-surface-2 text-text-secondary",
  LISTA: "bg-success-soft text-success-text",
  PARCIAL: "bg-warning-soft text-warning-text",
  FALTA: "bg-warning-soft text-warning-text",
};

function textoLinea(l: LineaPedidoDetalle): string {
  if (l.estadoLinea === "ANULADA") return "Sin entregar";
  if (l.estadoLinea === "ENTREGADA") return "Entregado";
  if (l.estadoLinea === "LISTA") return "En bodega";
  if (l.estadoLinea === "PARCIAL") return `Hay ${num(l.disponible)} de ${num(l.pendiente)}`;
  return "Falta todo";
}

function PedidosView({ pathname }: { pathname: string }) {
  const router = useRouter();
  const { authFetch, can } = useAuth();
  const [reload, setReload] = useState(0);
  const [q, setQ] = useState("");
  const [fEstado, setFEstado] = useState("");
  const [fDisponibilidad, setFDisponibilidad] = useState("");
  const [pagina, setPagina] = useState(1);
  const [porPagina, setPorPagina] = useState(25);
  const [sel, setSel] = useState<string | null>(null);
  const [nuevo, setNuevo] = useState(false);
  const [anulando, setAnulando] = useState<PedidoRow | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; text: string } | null>(null);
  const [hoyTexto, setHoyTexto] = useState("");

  useEffect(() => {
    setHoyTexto(new Date().toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  }, []);

  const { data, err } = useFetch<PedidoRow[]>("/pedidos", reload);

  const filtradas = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (data ?? []).filter((p) => {
      if (fEstado && p.estado !== fEstado) return false;
      if (fDisponibilidad === "listos" && !(vivo(p) && p.listos > 0)) return false;
      if (fDisponibilidad === "faltan" && !(vivo(p) && p.faltantes > 0)) return false;
      if (fDisponibilidad === "viejos" && !(vivo(p) && p.dias >= DIAS_ENCARGO_VIEJO)) return false;
      if (!t) return true;
      return (
        p.numero.toLowerCase().includes(t) ||
        p.cliente.toLowerCase().includes(t) ||
        (p.documento ?? "").toLowerCase().includes(t) ||
        (p.productos ?? "").toLowerCase().includes(t)
      );
    });
  }, [data, q, fEstado, fDisponibilidad]);

  useEffect(() => { setPagina(1); }, [q, fEstado, fDisponibilidad, porPagina]);

  const metricas = useMemo(() => {
    const abiertos = (data ?? []).filter(vivo);
    return {
      abiertos: abiertos.length,
      listos: abiertos.filter((p) => p.listos > 0).length,
      esperando: abiertos.filter((p) => p.faltantes > 0).length,
      espera: abiertos.reduce((max, p) => Math.max(max, p.dias), 0),
    };
  }, [data]);

  const paginas = Math.max(1, Math.ceil(filtradas.length / porPagina));
  const visibles = useMemo(
    () => filtradas.slice((pagina - 1) * porPagina, pagina * porPagina),
    [filtradas, pagina, porPagina],
  );
  const seleccionado = filtradas.find((p) => p.id === sel) ?? null;
  const filaActiva = seleccionado ? visibles.findIndex((p) => p.id === seleccionado.id) : -1;

  async function anular(p: PedidoRow) {
    setAviso(null);
    try {
      const res = await authFetch(`/pedidos/${p.id}/anular`, { method: "POST" });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message ?? "No se pudo anular el pedido");
      setAviso({ ok: true, text: `${p.numero} quedó anulado. Sigue en la lista y conserva su número, pero ya no se puede entregar.` });
      setReload((r) => r + 1);
    } catch (e) {
      setAviso({ ok: false, text: mensajeDeError(e) });
    } finally { setAnulando(null); }
  }

  function exportar() {
    descargarArchivo(
      "pedidos.csv",
      aCsv(
        ["Pedido", "Creado", "Cliente", "NIT / CC", "Teléfono", "Ítems", "Entregados", "Listos", "Faltantes", "Días", "Estado", "En compra"],
        filtradas.map((p) => [
          p.numero,
          new Date(p.creadoEn).toLocaleDateString("es-CO"),
          p.cliente,
          p.documento ?? "",
          p.telefono ?? "",
          p.items,
          p.entregados,
          p.listos,
          p.faltantes,
          p.dias,
          estadoPed(p.estado).texto,
          p.enCompra.join(" "),
        ]),
      ),
    );
  }

  return (
    <>
      {nuevo && (
        <NuevoPedidoModal
          onClose={() => setNuevo(false)}
          onCreado={(texto) => { setNuevo(false); setAviso({ ok: true, text: texto }); setReload((r) => r + 1); }}
        />
      )}
      {anulando && (
        <AnularPedidoModal
          fila={anulando}
          onClose={() => setAnulando(null)}
          onConfirmar={() => void anular(anulando)}
        />
      )}

      <header className="flex flex-wrap items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
          <Icon name="clipboard-list" size={22} />
        </span>
        <div className="flex flex-col">
          <h1 className="text-[22px] font-bold tracking-tight text-text-primary">Pedidos y encargos</h1>
          <span className="min-h-[18px] text-[13px] text-text-tertiary">{hoyTexto}</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {can(PERM.POS_SELL) && (
            <button onClick={() => setNuevo(true)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-2 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover">
              <Icon name="plus" size={15} /> Nuevo pedido
            </button>
          )}
        </div>
      </header>

      {err && <ErrorBox />}
      {aviso && (
        <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${aviso.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={aviso.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {aviso.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border-subtle bg-surface p-2">
        <label className="flex h-9 min-w-[240px] flex-1 items-center gap-2 rounded-lg border border-border-default bg-canvas px-3">
          <Icon name="search" size={15} className="shrink-0 text-text-tertiary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por número, cliente, NIT o producto encargado…"
            className="w-full bg-transparent text-[14px] text-text-primary outline-none placeholder:text-text-tertiary"
          />
          {q && (
            <button onClick={() => setQ("")} aria-label="Limpiar búsqueda" className="shrink-0 text-text-tertiary hover:text-text-primary">
              <Icon name="x" size={14} />
            </button>
          )}
        </label>
        <FiltroSelect label="Estado" value={fEstado} onChange={setFEstado}
          opciones={Object.entries(ESTADOS_PEDIDO).map(([v, e]) => ({ v, label: e.texto }))} />
        <FiltroSelect label="Disponibilidad" value={fDisponibilidad} onChange={setFDisponibilidad} todos="Todas"
          opciones={[
            { v: "listos", label: "Hay algo para entregar" },
            { v: "faltan", label: "Esperando mercancía" },
            { v: "viejos", label: `Esperando ${DIAS_ENCARGO_VIEJO} días o más` },
          ]} />
        <button
          onClick={exportar}
          disabled={filtradas.length === 0}
          title="Descarga un CSV que Excel abre directo"
          className="flex h-9 items-center gap-1.5 rounded-lg px-3 text-[14px] font-semibold text-text-secondary transition-colors hover:bg-surface-2 disabled:opacity-40"
        >
          <Icon name="download" size={15} /> Exportar
        </button>
      </div>

      <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border-subtle px-4 py-3">
            <Metrica label="Encargos abiertos" value={num(metricas.abiertos)} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="Con algo listo para entregar" value={num(metricas.listos)} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="Esperando mercancía" value={num(metricas.esperando)} tone={metricas.esperando > 0 ? "warning" : undefined} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="Espera más larga" value={metricas.abiertos ? `${num(metricas.espera)} días` : "—"}
              tone={metricas.espera >= DIAS_ENCARGO_VIEJO ? "warning" : undefined} />
          </div>

          {!data ? <Loading /> : filtradas.length === 0 ? <Empty text="Sin pedidos que coincidan. Crea uno con «Nuevo pedido»." /> : (
            <Table
              cols={[
                { key: "num", label: "Pedido" },
                { key: "cliente", label: "Cliente" },
                { key: "entrega", label: "Entrega" },
                { key: "espera", label: "Espera", align: "right" },
                { key: "estado", label: "Estado", align: "right" },
              ]}
              activeRow={filaActiva >= 0 ? filaActiva : undefined}
              onRow={(_r, i) => setSel(visibles[i].id)}
              rows={visibles.map((p) => {
                const est = estadoPed(p.estado);
                const tono = tonoPedido(p);
                const muerto = !vivo(p);
                const punto = tono === "ok" ? "bg-success" : tono === "falta" ? "bg-warning" : "bg-text-tertiary";
                const avance = p.items > 0 ? Math.round((p.entregados / p.items) * 100) : 0;
                const nota = p.estado === "COMPLETADO" ? "entregado completo"
                  : p.estado === "ANULADO" ? "anulado"
                  : p.listos > 0 ? `${num(p.listos)} ${p.listos === 1 ? "ítem listo" : "ítems listos"} para entregar`
                  : p.enCompra.length > 0 ? `${num(p.faltantes)} por llegar · ${p.enCompra[0]}`
                  : `${num(p.faltantes)} sin conseguir`;
                return {
                  num: (
                    <span className={`flex flex-col leading-tight ${muerto ? "opacity-60" : ""}`}>
                      <span className="font-semibold tabular-nums text-text-primary">{p.numero}</span>
                      <span className="text-[12px] text-text-tertiary">{new Date(p.creadoEn).toLocaleDateString("es-CO", { day: "2-digit", month: "short" })}</span>
                    </span>
                  ),
                  cliente: (
                    <span className={`flex flex-col leading-tight ${muerto ? "opacity-60" : ""}`}>
                      <span className="truncate text-text-primary">{p.cliente}</span>
                      {p.documento && <span className="text-[12px] text-text-tertiary">{p.documento}</span>}
                    </span>
                  ),
                  entrega: (
                    <span className={`flex items-center gap-2 ${muerto ? "opacity-60" : ""}`}>
                      <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${punto}`} />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="text-[13px] tabular-nums text-text-secondary">{num(p.entregados)} de {num(p.items)} entregado</span>
                        <span className="flex h-1 overflow-hidden rounded-full bg-border-subtle">
                          <span className="bg-brand" style={{ width: `${avance}%` }} />
                        </span>
                        <span className={`truncate text-[12px] ${tono === "falta" ? "text-warning-text" : "text-text-tertiary"}`}>{nota}</span>
                      </span>
                    </span>
                  ),
                  espera: muerto
                    ? <span className="text-text-tertiary">—</span>
                    : <span className={`font-semibold tabular-nums ${p.dias >= DIAS_ENCARGO_VIEJO ? "text-warning-text" : "text-text-secondary"}`}>{num(p.dias)} días</span>,
                  estado: <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${est.clase}`}>{est.texto}</span>,
                };
              })}
            />
          )}

          {data && filtradas.length > 0 && (
            <div className="border-t border-border-subtle px-4 py-2.5">
              <Pagination
                meta={{ page: pagina, pageSize: porPagina, total: filtradas.length, pageCount: paginas }}
                onPage={setPagina}
                onPageSize={setPorPagina}
              />
            </div>
          )}
        </section>

        {seleccionado && (
          <PanelPedido
            fila={seleccionado}
            onCerrar={() => setSel(null)}
            onEntregar={() => router.push(`/pos?pedido=${seleccionado.id}`)}
            onAnular={() => setAnulando(seleccionado)}
          />
        )}
      </div>
    </>
  );
}

/**
 * Detalle del encargo: qué se pidió, qué se entregó ya y —de lo que falta— qué
 * está en bodega esperando a que el cliente venga y qué sigue sin llegar. Antes
 * esto solo se podía ver cargando el pedido en el POS.
 */
function PanelPedido({ fila, onCerrar, onEntregar, onAnular }: {
  fila: PedidoRow; onCerrar: () => void; onEntregar: () => void; onAnular: () => void;
}) {
  const api = useApi();
  const [det, setDet] = useState<PedidoDetalle | null | undefined>(undefined);

  useEffect(() => {
    let sigue = true;
    setDet(undefined);
    api<PedidoDetalle>(`/pedidos/${fila.id}`)
      .then((d) => sigue && setDet(d))
      .catch(() => sigue && setDet(null));
    return () => { sigue = false; };
  }, [api, fila.id]);

  const est = estadoPed(fila.estado);
  const abierto = vivo(fila);
  const hayListos = fila.listos > 0;

  /**
   * Avisar al cliente que ya le llegó. No hay envío automático de pedidos, así
   * que se abre WhatsApp con el mensaje escrito: es honesto: nadie cree que se
   * mandó solo, y en el mostrador es lo que se hace de todas formas.
   */
  function avisar() {
    const digitos = (fila.telefono ?? "").replace(/\D/g, "");
    if (!digitos) return;
    const destino = digitos.length === 10 ? `57${digitos}` : digitos;
    const mensaje = [
      `Pedido ${fila.numero}`,
      hayListos
        ? `Ya tenemos ${fila.listos === 1 ? "un ítem" : `${fila.listos} ítems`} de su encargo listos para entregar.`
        : "Le contamos cómo va su encargo.",
      "Puede pasar a recogerlos cuando guste.",
    ].join("\n");
    window.open(`https://wa.me/${destino}?text=${encodeURIComponent(mensaje)}`, "_blank");
  }

  const iconoBtn = "flex h-9 w-9 items-center justify-center rounded-lg border border-border-default transition-colors hover:bg-surface-2 disabled:opacity-50";

  return (
    <aside className="flex w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface xl:sticky xl:top-0 xl:w-[388px]">
      <div className="flex items-start gap-2 border-b border-border-subtle px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-[16px] font-bold tracking-tight tabular-nums text-text-primary">{fila.numero}</span>
            <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${est.clase}`}>{est.texto}</span>
          </div>
          <span className="truncate text-[13px] text-text-secondary">
            {fila.cliente}{fila.documento ? ` · ${fila.documento}` : ""}
          </span>
          <span className="text-[12px] text-text-tertiary">
            Encargado el {new Date(fila.creadoEn).toLocaleDateString("es-CO", { dateStyle: "long" })}
            {abierto ? ` · lleva ${num(fila.dias)} ${fila.dias === 1 ? "día" : "días"}` : ""}
          </span>
        </div>
        <button onClick={onCerrar} aria-label="Cerrar detalle" className="shrink-0 text-text-tertiary hover:text-text-primary">
          <Icon name="x" size={17} />
        </button>
      </div>

      <div className="flex flex-col gap-3.5 overflow-y-auto p-4">
        {abierto && fila.faltantes === 0 && (
          <div className="flex items-start gap-2.5 rounded-xl bg-success-soft px-3 py-2.5">
            <Icon name="package-check" size={16} className="mt-0.5 shrink-0 text-success-text" />
            <div className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className="text-[13px] font-semibold text-success-text">Llegó todo lo que falta</span>
              <span className="text-[12px] text-success-text">Se puede entregar completo: avísale al cliente que pase.</span>
            </div>
          </div>
        )}
        {abierto && fila.faltantes > 0 && (
          <div className="flex items-start gap-2.5 rounded-xl bg-warning-soft px-3 py-2.5">
            <Icon name="hourglass" size={16} className="mt-0.5 shrink-0 text-warning-text" />
            <div className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className="text-[13px] font-semibold text-warning-text">
                {num(fila.faltantes)} {fila.faltantes === 1 ? "ítem" : "ítems"} sin mercancía
              </span>
              <span className="text-[12px] text-warning-text">
                {fila.enCompra.length > 0
                  ? `Vienen en ${fila.enCompra.join(", ")}, todavía sin recibir.`
                  : "No están en ninguna orden de compra: nadie los ha pedido al proveedor."}
              </span>
            </div>
          </div>
        )}
        {fila.estado === "COMPLETADO" && (
          <div className="flex items-center gap-2.5 rounded-xl bg-success-soft px-3 py-2.5 text-[13px] text-success-text">
            <Icon name="check" size={16} className="shrink-0" /> Entregado completo.
          </div>
        )}

        {det === undefined ? <Loading /> : det === null ? <ErrorBox msg="No se pudo cargar el detalle." /> : (
          <div className="flex flex-col gap-2">
            <span className="text-[12px] font-semibold uppercase tracking-wider text-text-tertiary">
              {num(det.resumen.items)} {det.resumen.items === 1 ? "ítem" : "ítems"} · {num(det.resumen.entregados)} entregados
            </span>
            <div className="flex flex-col gap-2">
              {det.resumen.lineas.map((l) => (
                <div key={l.id} className="flex items-center gap-2.5">
                  <span className="min-w-0 flex-1 truncate text-[14px] text-text-primary" title={`${l.descripcion} · ${l.sku}`}>{l.descripcion}</span>
                  <span className="shrink-0 text-[13px] tabular-nums text-text-tertiary">{num(l.cantidad)} {l.udm}</span>
                  <span className={`w-[104px] shrink-0 rounded-full px-2 py-0.5 text-center text-[12px] font-semibold ${CHIP_LINEA[l.estadoLinea]}`}>
                    {textoLinea(l)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {fila.telefono && (
          <div className="flex items-center gap-2.5 rounded-xl bg-surface-2 px-3 py-2.5">
            <Icon name="contact" size={16} className="shrink-0 text-text-secondary" />
            <div className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className="truncate text-[13px] font-semibold text-text-primary">{fila.cliente}</span>
              <span className="text-[12px] tabular-nums text-text-tertiary">{fila.telefono}</span>
            </div>
            <button onClick={avisar} title="Avisar por WhatsApp" aria-label="Avisar por WhatsApp" className={`${iconoBtn} text-success-text`}>
              <Icon name="message-circle" size={16} />
            </button>
            <a href={`tel:${fila.telefono.replace(/\s/g, "")}`} title="Llamar" aria-label="Llamar" className={`${iconoBtn} text-brand`}>
              <Icon name="phone" size={16} />
            </a>
          </div>
        )}
      </div>

      {abierto && (
        <div className="flex flex-col gap-1.5 border-t border-border-subtle px-4 py-2.5">
          <button
            onClick={onEntregar}
            disabled={!hayListos}
            title={hayListos ? undefined : "Todavía no ha llegado nada de lo que falta"}
            className="flex items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Icon name="clipboard-check" size={15} />
            {hayListos ? `Entregar ${num(fila.listos)} ${fila.listos === 1 ? "ítem listo" : "ítems listos"} en el POS` : "Nada para entregar todavía"}
          </button>
          <div className="flex items-center gap-2">
            <button onClick={avisar} disabled={!fila.telefono} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary transition-colors hover:bg-surface-2 disabled:opacity-50">
              <Icon name="message-circle" size={15} /> Avisar al cliente
            </button>
            <button onClick={onAnular} className="rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-error-text transition-colors hover:bg-surface-2">
              Anular
            </button>
          </div>
          <span className="text-[12px] text-text-tertiary">
            Al entregar se abre el POS con las líneas del pedido; lo que no se despache sigue pendiente en este mismo encargo.
          </span>
        </div>
      )}
    </aside>
  );
}

function AnularPedidoModal({ fila, onClose, onConfirmar }: {
  fila: PedidoRow; onClose: () => void; onConfirmar: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-sm overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="alert-circle" size={16} className="text-error-text" /> Anular {fila.numero}
          </h3>
          <button onClick={onClose} aria-label="Cerrar" className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>
        <div className="space-y-3 p-4">
          <p className="text-[13px] text-text-secondary">
            El encargo de <b className="text-text-primary">{fila.cliente}</b> deja de estar pendiente y ya no se podrá entregar.
          </p>
          <p className="text-[13px] text-text-tertiary">
            No se borra: conserva su número y sigue en la lista como <b>Anulado</b>. Si lo encargado ya está en bodega,
            queda disponible para el siguiente cliente que lo pida.
          </p>
        </div>
        <div className="flex justify-end gap-2 border-t border-border-subtle px-4 py-3">
          <button onClick={onClose} className="rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
          <button onClick={onConfirmar} className="rounded-lg bg-error px-4 py-2 text-[14px] font-semibold text-white hover:opacity-90">Anular pedido</button>
        </div>
      </div>
    </div>
  );
}

/**
 * Alta del encargo, ahora en un modal: antes era una tarjeta desplegable que
 * empujaba la lista hacia abajo, así que crear un pedido escondía los que ya
 * estaban esperando.
 *
 * La búsqueda muestra las EXISTENCIAS de cada producto (sumando bodegas): quien
 * toma el encargo ve de una vez qué hay que conseguirle al proveedor y qué se
 * podría entregar el mismo día.
 */
function NuevoPedidoModal({ onClose, onCreado }: { onClose: () => void; onCreado: (texto: string) => void }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [clienteQ, setClienteQ] = useState("");
  const [clienteResults, setClienteResults] = useState<Cliente[]>([]);
  const [clienteSel, setClienteSel] = useState<Cliente | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [lineas, setLineas] = useState<Array<{ producto: Producto; udmId: string; cantidad: string }>>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (clienteSel || !clienteQ.trim()) { setClienteResults([]); return; }
    const t = setTimeout(() => { void api<Cliente[]>(`/gestion/terceros?rol=cliente&q=${encodeURIComponent(clienteQ)}`).then(setClienteResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [clienteQ, clienteSel, api]);

  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, api]);

  function addLinea(p: Producto) {
    if (!lineas.some((l) => l.producto.id === p.id)) {
      setLineas((s) => [...s, { producto: p, udmId: p.udms?.find((u) => u.esBase)?.udm?.id ?? "", cantidad: "1" }]);
    }
    setQ(""); setResults([]);
  }

  /** Existencias en la UDM de la línea; sirve para avisar qué hay que conseguir. */
  function disponible(l: { producto: Producto; udmId: string }): number {
    const base = Number(l.producto.stockTotal ?? 0);
    const factor = Number(l.producto.udms?.find((u) => u.udm.id === l.udmId)?.factor ?? 1) || 1;
    return base / factor;
  }

  const porConseguir = lineas.filter((l) => disponible(l) < Number(l.cantidad || 0)).length;

  async function crear() {
    if (!clienteSel) { setMsg("Elige el cliente que hace el encargo."); return; }
    if (lineas.length === 0) { setMsg("Agrega al menos un producto."); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/pedidos", {
        method: "POST",
        body: JSON.stringify({
          terceroId: clienteSel.id,
          lineas: lineas.map((l) => ({ productoId: l.producto.id, udmId: l.udmId, cantidad: Number(l.cantidad) })),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message ?? "No se pudo crear el pedido");
      onCreado(`Pedido ${json.numero} creado para ${clienteSel.nombre}.`);
    } catch (e) {
      setMsg(mensajeDeError(e));
    } finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center" onClick={onClose}>
      <div className="my-auto flex max-h-[calc(100vh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="clipboard-list" size={16} className="text-brand" /> Nuevo pedido / encargo
          </h3>
          <button onClick={onClose} aria-label="Cerrar" className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>

        <div className="flex flex-col gap-4 overflow-y-auto p-4">
          <div>
            <label className={LABEL}>Cliente *</label>
            {clienteSel ? (
              <div className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                <Icon name="user-check" size={15} className="text-brand" />
                <span className="flex-1 text-[14px] font-semibold text-text-primary">{clienteSel.nombre}</span>
                {clienteSel.documento && <span className="text-[12px] text-text-tertiary">{clienteSel.documento}</span>}
                <button onClick={() => { setClienteSel(null); setClienteQ(""); }} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
              </div>
            ) : (
              <div className="relative">
                <input className={FIELD} value={clienteQ} onChange={(e) => setClienteQ(e.target.value)} placeholder="Busca el cliente por nombre o documento…" />
                {clienteResults.length > 0 && (
                  <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded-lg border border-border-subtle bg-surface shadow-lg">
                    {clienteResults.map((c) => (
                      <li key={c.id}><button type="button" onClick={() => { setClienteSel(c); setClienteResults([]); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2"><Icon name="contact" size={14} className="text-brand" /><span className="flex-1 truncate">{c.nombre}</span>{c.documento && <span className="text-[12px] text-text-tertiary">{c.documento}</span>}</button></li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-[12px] text-text-tertiary">El encargo requiere un cliente registrado: es a quien se le avisa cuando llegue.</p>
              </div>
            )}
          </div>

          <div className="relative">
            <label className={LABEL}>Agregar producto</label>
            <input className={FIELD} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre o SKU…" />
            {results.length > 0 && (
              <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                {results.map((p) => {
                  const hay = Number(p.stockTotal ?? 0);
                  return (
                    <li key={p.id}>
                      <button type="button" onClick={() => addLinea(p)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                        <Icon name="package" size={14} className="text-brand" />
                        <span className="flex-1 truncate">{p.nombre}</span>
                        <span className="text-[12px] text-text-tertiary">{p.sku}</span>
                        <span className={`w-[104px] shrink-0 text-right text-[12px] font-semibold ${hay > 0 ? "text-success-text" : "text-warning-text"}`}>
                          {hay > 0 ? `${num(hay)} en bodega` : "por encargo"}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {lineas.length > 0 && (
            <div className="flex flex-col gap-2">
              {lineas.map((l, i) => {
                const hay = disponible(l);
                const pedida = Number(l.cantidad || 0);
                const falta = Math.max(0, pedida - hay);
                return (
                  <div key={l.producto.id} className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                    <Icon name="package" size={14} className="shrink-0 text-brand" />
                    <span className="flex min-w-0 flex-1 flex-col leading-tight">
                      <span className="truncate text-[14px] font-medium text-text-primary">{l.producto.nombre}</span>
                      <span className={`text-[12px] ${falta > 0 ? "text-warning-text" : "text-success-text"}`}>
                        {falta > 0 ? `${num(hay)} en bodega · hay que conseguir ${num(falta)}` : `${num(hay)} en bodega · se puede entregar ya`}
                      </span>
                    </span>
                    <input type="number" min="0" step="any" value={l.cantidad} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, cantidad: e.target.value } : x))} className="w-20 shrink-0 rounded-md border border-border-default bg-surface px-2 py-1 text-right text-[14px] outline-none focus:border-border-focus" />
                    <select value={l.udmId} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, udmId: e.target.value } : x))} className="shrink-0 rounded-md border border-border-default bg-surface px-1.5 py-1 text-[12px] outline-none focus:border-border-focus">
                      {(l.producto.udms ?? []).map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}</option>)}
                    </select>
                    <button onClick={() => setLineas((s) => s.filter((_, j) => j !== i))} aria-label="Quitar" className="shrink-0 text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                  </div>
                );
              })}
            </div>
          )}

          {lineas.length > 0 && (
            <div className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-text">
              <Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" />
              <span>
                {porConseguir > 0
                  ? <>De {num(lineas.length)} {lineas.length === 1 ? "ítem" : "ítems"}, <b>{num(porConseguir)} hay que conseguirlo{porConseguir === 1 ? "" : "s"}</b>. </>
                  : <>Todo lo encargado está en bodega. </>}
                El pedido no cobra ni descuenta existencias: se entrega y se factura en el POS.
              </span>
            </div>
          )}

          {msg && (
            <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text">
              <Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {msg}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-4 py-3">
          <button onClick={onClose} className="rounded-lg px-3.5 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
          <button onClick={() => void crear()} disabled={busy} className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
            {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Crear pedido
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Ventas · Cotizaciones ─────────────────────────
 *
 * Mismo esqueleto que la pantalla de facturas: lista a la izquierda, detalle de
 * la seleccionada al lado. Aquí lo que manda no es el estado de pago sino el
 * PLAZO: una cotización es un documento que se muere solo, y la pantalla
 * anterior enseñaba la fecha de vencimiento sin decir cuánto falta.
 */

type CotizacionRow = {
  id: string; numero: string; cliente: string; documento: string | null;
  total: string; creadoEn: string; validaHasta: string; items: number;
  estado: string; convertida: boolean; facturaId: string | null; facturaNumero: string | null;
  /** Nombres y SKU de lo cotizado, aplanados por el backend solo para buscar. */
  productos: string;
};

type CotizacionDetalle = {
  id: string; numero: string; estado: string; creadoEn: string; validaHasta: string; total: string;
  tercero: { id: string; nombre: string; documento: string; telefono: string | null; email: string | null } | null;
  resumen: {
    lineas: { descripcion: string; sku: string; cantidad: number; precioUnitario: number; descuento: number; ivaPct: number; total: number }[];
    subtotal: string; descuentoTotal: string; ivaTotal: string;
  };
};

/** Tope que devuelve el backend por período. Debe coincidir con `cotizaciones.service`. */
const TOPE_COTIZACIONES = 500;

const ESTADOS_COTIZACION: Record<string, { texto: string; clase: string }> = {
  VIGENTE: { texto: "Vigente", clase: "bg-success-soft text-success-text" },
  CONVERTIDA: { texto: "Convertida", clase: "bg-info-soft text-info-text" },
  VENCIDA: { texto: "Vencida", clase: "bg-error-soft text-error-text" },
  ANULADA: { texto: "Anulada", clase: "bg-surface-2 text-text-secondary" },
};
const estadoCot = (e: string) => ESTADOS_COTIZACION[e] ?? { texto: e, clase: "bg-surface-2 text-text-secondary" };

/**
 * Días que le quedan de vida, contados por DÍA y no por horas: una cotización
 * que vence mañana debe decir «en 1 día» a cualquier hora, no «en 0».
 */
function diasHasta(iso: string): number {
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const fin = new Date(iso); fin.setHours(0, 0, 0, 0);
  return Math.round((fin.getTime() - hoy.getTime()) / 86_400_000);
}

function textoVigencia(dias: number): string {
  if (dias === 0) return "vence hoy";
  if (dias === 1) return "en 1 día";
  if (dias > 1) return `en ${dias} días`;
  return dias === -1 ? "hace 1 día" : `hace ${-dias} días`;
}

/** Umbral a partir del cual la cotización pide una llamada, no una consulta. */
const DIAS_URGENTE = 3;

function CotizacionesView({ pathname }: { pathname: string }) {
  const { authFetch, can } = useAuth();
  const router = useRouter();
  const [reload, setReload] = useState(0);
  const [periodo, setPeriodo] = useState<Periodo>("mes");
  const [custom, setCustom] = useState(() => rangoPeriodo("mes", { desde: "", hasta: "" }));
  const [q, setQ] = useState("");
  const [fEstado, setFEstado] = useState("");
  const [fVigencia, setFVigencia] = useState("");
  const [pagina, setPagina] = useState(1);
  const [porPagina, setPorPagina] = useState(25);
  const [sel, setSel] = useState<string | null>(null);
  const [pdfId, setPdfId] = useState<string | null>(null);
  const [ampliando, setAmpliando] = useState<CotizacionRow | null>(null);
  const [anulando, setAnulando] = useState<CotizacionRow | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; text: string } | null>(null);
  const [hoyTexto, setHoyTexto] = useState("");

  useEffect(() => {
    setHoyTexto(new Date().toLocaleDateString("es-CO", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  }, []);

  const ruta = useMemo(() => {
    const r = rangoPeriodo(periodo, custom);
    const qs = new URLSearchParams({ limite: String(TOPE_COTIZACIONES) });
    if (r.desde) qs.set("desde", r.desde);
    if (r.hasta) qs.set("hasta", r.hasta);
    return `/cotizaciones?${qs.toString()}`;
  }, [periodo, custom]);

  const { data, err } = useFetch<CotizacionRow[]>(ruta, reload);

  const filtradas = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (data ?? []).filter((c) => {
      if (fEstado && c.estado !== fEstado) return false;
      if (fVigencia) {
        const viva = c.estado === "VIGENTE";
        const d = diasHasta(c.validaHasta);
        if (fVigencia === "urgente" && !(viva && d <= DIAS_URGENTE)) return false;
        if (fVigencia === "semana" && !(viva && d <= 7)) return false;
        if (fVigencia === "vencidas" && c.estado !== "VENCIDA") return false;
      }
      if (!t) return true;
      return (
        c.numero.toLowerCase().includes(t) ||
        c.cliente.toLowerCase().includes(t) ||
        (c.documento ?? "").toLowerCase().includes(t) ||
        (c.facturaNumero ?? "").toLowerCase().includes(t) ||
        (c.productos ?? "").toLowerCase().includes(t)
      );
    });
  }, [data, q, fEstado, fVigencia]);

  useEffect(() => { setPagina(1); }, [q, fEstado, fVigencia, ruta, porPagina]);

  const metricas = useMemo(() => {
    const vigentes = filtradas.filter((c) => c.estado === "VIGENTE");
    return {
      cotizado: vigentes.reduce((a, c) => a + Number(c.total), 0),
      documentos: filtradas.length,
      porVencer: vigentes.filter((c) => diasHasta(c.validaHasta) <= DIAS_URGENTE).length,
      convertidas: filtradas.filter((c) => c.estado === "CONVERTIDA").length,
    };
  }, [filtradas]);

  const paginas = Math.max(1, Math.ceil(filtradas.length / porPagina));
  const visibles = useMemo(
    () => filtradas.slice((pagina - 1) * porPagina, pagina * porPagina),
    [filtradas, pagina, porPagina],
  );
  const seleccionada = filtradas.find((c) => c.id === sel) ?? null;
  const filaActiva = seleccionada ? visibles.findIndex((c) => c.id === seleccionada.id) : -1;
  const truncado = (data?.length ?? 0) >= TOPE_COTIZACIONES;

  async function ampliar(c: CotizacionRow, dias: number) {
    setAviso(null);
    try {
      const res = await authFetch(`/cotizaciones/${c.id}/validez`, { method: "PATCH", body: JSON.stringify({ dias }) });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message ?? "No se pudo ampliar la validez");
      setAviso({ ok: true, text: `${c.numero} vuelve a estar vigente hasta el ${new Date(json.validaHasta).toLocaleDateString("es-CO", { day: "numeric", month: "long" })}.` });
      setReload((r) => r + 1);
    } catch (e) {
      setAviso({ ok: false, text: String((e as Error).message) });
    } finally { setAmpliando(null); }
  }

  async function anular(c: CotizacionRow) {
    setAviso(null);
    try {
      const res = await authFetch(`/cotizaciones/${c.id}/anular`, { method: "POST" });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.message ?? "No se pudo anular la cotización");
      setAviso({ ok: true, text: `${c.numero} quedó anulada. Sigue en la lista y conserva su número, pero ya no se puede convertir en venta.` });
      setReload((r) => r + 1);
    } catch (e) {
      setAviso({ ok: false, text: String((e as Error).message) });
    } finally { setAnulando(null); }
  }

  function exportar() {
    const r = rangoPeriodo(periodo, custom);
    descargarArchivo(
      `cotizaciones-${r.desde || "todas"}${r.hasta && r.hasta !== r.desde ? `-a-${r.hasta}` : ""}.csv`,
      aCsv(
        ["Cotización", "Creada", "Cliente", "NIT / CC", "Ítems", "Total", "Válida hasta", "Días", "Estado", "Factura"],
        filtradas.map((c) => [
          c.numero,
          new Date(c.creadoEn).toLocaleDateString("es-CO"),
          c.cliente,
          c.documento ?? "",
          c.items,
          Number(c.total),
          new Date(c.validaHasta).toLocaleDateString("es-CO"),
          diasHasta(c.validaHasta),
          estadoCot(c.estado).texto,
          c.facturaNumero ?? "",
        ]),
      ),
    );
  }

  const etiquetaPeriodo = periodo === "hoy" ? "hoy"
    : periodo === "7d" ? "en los últimos 7 días"
    : periodo === "mes" ? "en lo corrido del mes"
    : "en el período";

  return (
    <>
      {pdfId && <CotizacionPdfModal cotizacionId={pdfId} onClose={() => setPdfId(null)} />}
      {ampliando && (
        <AmpliarValidezModal
          numero={ampliando.numero}
          onClose={() => setAmpliando(null)}
          onConfirmar={(d) => void ampliar(ampliando, d)}
        />
      )}
      {anulando && (
        <AnularCotizacionModal
          fila={anulando}
          onClose={() => setAnulando(null)}
          onConfirmar={() => void anular(anulando)}
        />
      )}

      <header className="flex flex-wrap items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
          <Icon name="file-text" size={22} />
        </span>
        <div className="flex flex-col">
          <h1 className="text-[22px] font-bold tracking-tight text-text-primary">Cotizaciones</h1>
          <span className="min-h-[18px] text-[13px] text-text-tertiary">{hoyTexto}</span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <SelectorPeriodo periodo={periodo} setPeriodo={setPeriodo} custom={custom} setCustom={setCustom} />
          {can(PERM.POS_SELL) && (
            <button onClick={() => router.push("/pos")} className="flex items-center gap-1.5 rounded-lg bg-brand px-3.5 py-2 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover">
              <Icon name="plus" size={15} /> Cotizar en el POS
            </button>
          )}
        </div>
      </header>

      {err && <ErrorBox />}
      {aviso && (
        <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${aviso.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={aviso.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {aviso.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border-subtle bg-surface p-2">
        <label className="flex h-9 min-w-[240px] flex-1 items-center gap-2 rounded-lg border border-border-default bg-canvas px-3">
          <Icon name="search" size={15} className="shrink-0 text-text-tertiary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar por número, cliente, NIT o producto cotizado…"
            className="w-full bg-transparent text-[14px] text-text-primary outline-none placeholder:text-text-tertiary"
          />
          {q && (
            <button onClick={() => setQ("")} aria-label="Limpiar búsqueda" className="shrink-0 text-text-tertiary hover:text-text-primary">
              <Icon name="x" size={14} />
            </button>
          )}
        </label>
        <FiltroSelect label="Estado" value={fEstado} onChange={setFEstado}
          opciones={Object.entries(ESTADOS_COTIZACION).map(([v, e]) => ({ v, label: e.texto }))} />
        <FiltroSelect label="Vigencia" value={fVigencia} onChange={setFVigencia} todos="Todas"
          opciones={[
            { v: "urgente", label: `Vencen en ${DIAS_URGENTE} días o menos` },
            { v: "semana", label: "Vencen esta semana" },
            { v: "vencidas", label: "Ya vencidas" },
          ]} />
        <button
          onClick={exportar}
          disabled={filtradas.length === 0}
          title="Descarga un CSV que Excel abre directo"
          className="flex h-9 items-center gap-1.5 rounded-lg px-3 text-[14px] font-semibold text-text-secondary transition-colors hover:bg-surface-2 disabled:opacity-40"
        >
          <Icon name="download" size={15} /> Exportar
        </button>
      </div>

      {truncado && (
        <div className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-[13px] text-info-text">
          <Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" />
          El período tiene más de {num(TOPE_COTIZACIONES)} cotizaciones: se muestran las {num(TOPE_COTIZACIONES)} más recientes y las cifras de arriba solo cuentan esas. Acota el rango para verlo completo.
        </div>
      )}

      <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-border-subtle px-4 py-3">
            <Metrica label={`Cotizado vigente ${etiquetaPeriodo}`} value={money(metricas.cotizado)} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="Documentos" value={num(metricas.documentos)} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label={`Vencen en ${DIAS_URGENTE} días o menos`} value={num(metricas.porVencer)} tone={metricas.porVencer > 0 ? "warning" : undefined} />
            <span className="hidden h-7 w-px bg-border-subtle sm:block" />
            <Metrica label="Convertidas en venta" value={`${num(metricas.convertidas)} de ${num(metricas.documentos)}`} />
          </div>

          {!data ? <Loading /> : (
            <Table
              cols={[
                { key: "num", label: "Cotización" },
                { key: "cliente", label: "Cliente" },
                { key: "items", label: "Ítems", align: "right" },
                { key: "total", label: "Total", align: "right" },
                { key: "vigencia", label: "Vigencia" },
                { key: "estado", label: "Estado", align: "right" },
              ]}
              activeRow={filaActiva >= 0 ? filaActiva : undefined}
              onRow={(_r, i) => setSel(visibles[i].id)}
              rows={visibles.map((c) => {
                const est = estadoCot(c.estado);
                const muerta = c.estado === "ANULADA";
                const dias = diasHasta(c.validaHasta);
                const punto =
                  c.estado === "CONVERTIDA" ? "bg-info"
                  : c.estado === "VENCIDA" ? "bg-error"
                  : c.estado === "ANULADA" ? "bg-text-tertiary"
                  : dias <= DIAS_URGENTE ? "bg-warning"
                  : "bg-success";
                return {
                  num: (
                    <span className={`flex flex-col leading-tight ${muerta ? "opacity-60" : ""}`}>
                      <span className="font-semibold tabular-nums text-text-primary">{c.numero}</span>
                      <span className="text-[12px] text-text-tertiary">{new Date(c.creadoEn).toLocaleDateString("es-CO", { day: "2-digit", month: "short" })}</span>
                    </span>
                  ),
                  cliente: <span className={muerta ? "opacity-60" : ""}>{c.cliente}</span>,
                  items: <span className={muerta ? "opacity-60" : ""}>{num(c.items)}</span>,
                  total: <span className={`font-semibold text-text-primary ${muerta ? "opacity-60" : ""}`}>{money(c.total)}</span>,
                  vigencia: (
                    <span className="inline-flex items-center gap-2">
                      <span className={`h-[7px] w-[7px] shrink-0 rounded-full ${punto}`} />
                      {c.estado === "CONVERTIDA" ? (
                        <span className="flex flex-col leading-tight">
                          <span>{c.facturaNumero ?? "Facturada"}</span>
                          <span className="text-[12px] text-text-tertiary">convertida en venta</span>
                        </span>
                      ) : c.estado === "ANULADA" ? (
                        <span className="text-text-tertiary">—</span>
                      ) : (
                        <span className="flex flex-col leading-tight">
                          <span>{new Date(c.validaHasta).toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" })}</span>
                          <span className="text-[12px] text-text-tertiary">{textoVigencia(dias)}</span>
                        </span>
                      )}
                    </span>
                  ),
                  estado: <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${est.clase}`}>{est.texto}</span>,
                };
              })}
            />
          )}

          {data && filtradas.length > 0 && (
            <div className="border-t border-border-subtle px-4 py-2.5">
              <Pagination
                meta={{ page: pagina, pageSize: porPagina, total: filtradas.length, pageCount: paginas }}
                onPage={setPagina}
                onPageSize={setPorPagina}
              />
            </div>
          )}
        </section>

        {seleccionada && (
          <PanelCotizacion
            fila={seleccionada}
            onCerrar={() => setSel(null)}
            onPdf={() => setPdfId(seleccionada.id)}
            onConvertir={() => router.push(`/pos?cotizacion=${seleccionada.id}`)}
            onAmpliar={() => setAmpliando(seleccionada)}
            onAnular={() => setAnulando(seleccionada)}
          />
        )}
      </div>
    </>
  );
}

/**
 * Detalle de la cotización seleccionada: qué se cotizó, por cuánto y cuánto le
 * queda de vida. Antes esto solo se podía ver cargándola en el POS.
 */
function PanelCotizacion({ fila, onCerrar, onPdf, onConvertir, onAmpliar, onAnular }: {
  fila: CotizacionRow; onCerrar: () => void; onPdf: () => void; onConvertir: () => void; onAmpliar: () => void; onAnular: () => void;
}) {
  const api = useApi();
  const { authFetch, can } = useAuth();
  const [det, setDet] = useState<CotizacionDetalle | null | undefined>(undefined);
  const [envio, setEnvio] = useState<{ ok: boolean; text: string } | null>(null);
  const [enviando, setEnviando] = useState<"" | "email" | "whatsapp">("");

  useEffect(() => {
    let vivo = true;
    setDet(undefined); setEnvio(null);
    api<CotizacionDetalle>(`/cotizaciones/${fila.id}`)
      .then((d) => vivo && setDet(d))
      .catch(() => vivo && setDet(null));
    return () => { vivo = false; };
  }, [api, fila.id]);

  // Mismo trato que en facturas: si el canal automático no está configurado se
  // abre WhatsApp o el correo para mandarlo a mano, en vez de decir «enviado».
  async function enviar(canal: "email" | "whatsapp") {
    if (!det) return;
    const mensaje = [
      `Cotización ${det.numero}`,
      `Total: ${money(det.total)}`,
      `Válida hasta el ${new Date(det.validaHasta).toLocaleDateString("es-CO")}`,
    ].join("\n");
    const digitos = (det.tercero?.telefono ?? "").replace(/\D/g, "");
    const waTo = digitos ? (digitos.length === 10 ? `57${digitos}` : digitos) : "";
    const manual = canal === "email"
      ? `mailto:${det.tercero?.email ?? ""}?subject=${encodeURIComponent(`Cotización ${det.numero}`)}&body=${encodeURIComponent(mensaje)}`
      : `https://wa.me/${waTo}?text=${encodeURIComponent(mensaje)}`;
    setEnviando(canal); setEnvio(null);
    try {
      const res = await authFetch(`/cotizaciones/${fila.id}/enviar`, { method: "POST", body: JSON.stringify({ canal }) });
      const d = res.ok ? await res.json() : null;
      if (d?.ok && !d.simulado) {
        setEnvio({ ok: true, text: `Enviada por ${canal === "email" ? "correo" : "WhatsApp"} a ${d.destino}. El PDF va aparte.` });
      } else {
        window.open(manual, "_blank");
        setEnvio({
          ok: false,
          text: d?.simulado
            ? "Envío automático no configurado — se abrió para mandarlo a mano."
            : `No salió automático (${d?.mensaje ?? "el proveedor lo rechazó"}) — se abrió para mandarlo a mano.`,
        });
      }
    } catch {
      window.open(manual, "_blank");
      setEnvio({ ok: false, text: "Se abrió el canal para mandarlo a mano." });
    } finally { setEnviando(""); }
  }

  const est = estadoCot(fila.estado);
  const dias = diasHasta(fila.validaHasta);
  const viva = fila.estado === "VIGENTE";
  const vencida = fila.estado === "VENCIDA";
  const iconoBtn = "flex h-9 w-9 items-center justify-center rounded-lg border border-border-default transition-colors hover:bg-surface-2 disabled:opacity-50";

  return (
    <aside className="flex w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface xl:sticky xl:top-0 xl:w-[388px]">
      <div className="flex items-start gap-2 border-b border-border-subtle px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-[16px] font-bold tracking-tight tabular-nums text-text-primary">{fila.numero}</span>
            <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${est.clase}`}>{est.texto}</span>
          </div>
          <span className="truncate text-[13px] text-text-secondary">
            {fila.cliente}{fila.documento ? ` · NIT ${fila.documento}` : ""}
          </span>
          <span className="text-[12px] text-text-tertiary">
            Cotizada el {new Date(fila.creadoEn).toLocaleDateString("es-CO", { dateStyle: "long" })}
          </span>
        </div>
        <button onClick={onCerrar} aria-label="Cerrar detalle" className="shrink-0 text-text-tertiary hover:text-text-primary">
          <Icon name="x" size={17} />
        </button>
      </div>

      <div className="flex flex-col gap-3.5 overflow-y-auto p-4">
        {(viva || vencida) && (
          <div className={`flex items-center gap-2.5 rounded-xl px-3 py-2.5 ${vencida ? "bg-error-soft" : dias <= DIAS_URGENTE ? "bg-warning-soft" : "bg-surface-2"}`}>
            <Icon name="clock" size={16} className={`shrink-0 ${vencida ? "text-error-text" : dias <= DIAS_URGENTE ? "text-warning-text" : "text-text-tertiary"}`} />
            <div className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className={`text-[13px] font-semibold ${vencida ? "text-error-text" : dias <= DIAS_URGENTE ? "text-warning-text" : "text-text-secondary"}`}>
                {vencida ? `Venció ${textoVigencia(dias)}` : `Vence ${textoVigencia(dias)}`}
              </span>
              <span className={`text-[12px] ${vencida ? "text-error-text" : dias <= DIAS_URGENTE ? "text-warning-text" : "text-text-tertiary"}`}>
                {new Date(fila.validaHasta).toLocaleDateString("es-CO", { dateStyle: "full" })}
              </span>
            </div>
            <button onClick={onAmpliar} className="shrink-0 rounded-lg bg-surface px-2.5 py-1 text-[12px] font-semibold text-text-secondary hover:opacity-80">
              Ampliar validez
            </button>
          </div>
        )}

        {fila.estado === "CONVERTIDA" && (
          <div className="flex items-center gap-2.5 rounded-xl bg-info-soft px-3 py-2.5 text-[13px] text-info-text">
            <Icon name="check" size={16} className="shrink-0" />
            Se convirtió en la factura <b>{fila.facturaNumero ?? "de venta"}</b>.
          </div>
        )}

        {det === undefined ? <Loading /> : det === null ? <ErrorBox msg="No se pudo cargar el detalle." /> : (
          <>
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-semibold uppercase tracking-wider text-text-tertiary">
                {det.resumen.lineas.length} {det.resumen.lineas.length === 1 ? "producto" : "productos"}
              </span>
              <div className="flex flex-col gap-1.5">
                {det.resumen.lineas.map((l, i) => (
                  <div key={i} className="flex items-baseline gap-2.5">
                    <span className="min-w-0 flex-1 truncate text-[14px] text-text-primary" title={`${l.descripcion} · ${l.sku}`}>{l.descripcion}</span>
                    <span className="shrink-0 text-[13px] tabular-nums text-text-tertiary">{num(l.cantidad)}</span>
                    <span className="w-24 shrink-0 text-right text-[14px] tabular-nums text-text-secondary">{money(l.total)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="h-px bg-border-subtle" />

            <div className="flex flex-col gap-1.5">
              <div className="flex items-baseline gap-2">
                <span className="flex-1 text-[14px] text-text-secondary">Subtotal</span>
                <span className="text-[14px] tabular-nums text-text-secondary">{money(det.resumen.subtotal)}</span>
              </div>
              {Number(det.resumen.descuentoTotal) > 0 && (
                <div className="flex items-baseline gap-2">
                  <span className="flex-1 text-[14px] text-text-secondary">Descuento</span>
                  <span className="text-[14px] tabular-nums text-text-secondary">−{money(det.resumen.descuentoTotal)}</span>
                </div>
              )}
              <div className="flex items-baseline gap-2">
                <span className="flex-1 text-[14px] text-text-secondary">IVA</span>
                <span className="text-[14px] tabular-nums text-text-secondary">{money(det.resumen.ivaTotal)}</span>
              </div>
              <div className="flex items-baseline gap-2 pt-1">
                <span className="flex-1 text-[14px] font-semibold text-text-primary">Total</span>
                <span className="text-[19px] font-bold tracking-tight tabular-nums text-text-primary">{money(det.total)}</span>
              </div>
              <span className="text-[12px] text-text-tertiary">
                Precios e IVA de referencia. La liquidación fiscal se hace al facturar, con los precios de ese día.
              </span>
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-t border-border-subtle px-4 py-2.5">
        {envio && (
          <span className={`text-[12px] ${envio.ok ? "font-semibold text-success-text" : "text-text-secondary"}`}>
            {envio.ok ? "✓ " : ""}{envio.text}
          </span>
        )}
        {viva && (
          <button onClick={onConvertir} className="flex items-center justify-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover">
            <Icon name="repeat" size={15} /> Convertir en venta
          </button>
        )}
        <div className="flex items-center gap-2">
          <button onClick={onPdf} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary transition-colors hover:bg-surface-2">
            <Icon name="file-text" size={15} /> Ver PDF
          </button>
          <button onClick={() => void enviar("whatsapp")} disabled={!det || enviando !== ""} title="Enviar por WhatsApp" aria-label="Enviar por WhatsApp" className={`${iconoBtn} text-success-text`}>
            <Icon name={enviando === "whatsapp" ? "loader" : "message-circle"} size={16} className={enviando === "whatsapp" ? "animate-spin" : ""} />
          </button>
          <button onClick={() => void enviar("email")} disabled={!det || enviando !== ""} title="Enviar por correo" aria-label="Enviar por correo" className={`${iconoBtn} text-brand`}>
            <Icon name={enviando === "email" ? "loader" : "mail"} size={16} className={enviando === "email" ? "animate-spin" : ""} />
          </button>
          {/* Anular solo tiene sentido en la que sigue abierta: una CONVERTIDA
              se deshace anulando su factura, y una ANULADA ya está. */}
          {(viva || vencida) && can([PERM.VENTAS_ANULAR, PERM.POS_SELL]) && (
            <button onClick={onAnular} title="Anular cotización" aria-label="Anular cotización" className={`${iconoBtn} text-error-text`}>
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}

/**
 * Vista previa del PDF de la cotización.
 *
 * Se descarga con el token y se muestra desde un blob, no con un `<a href>`: la
 * ruta pide autenticación y un enlace pelado devolvería 401.
 */
function CotizacionPdfModal({ cotizacionId, onClose }: { cotizacionId: string; onClose: () => void }) {
  const { authFetch } = useAuth();
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    let vivo = true;
    let creada = "";
    setUrl(undefined);
    authFetch(`/cotizaciones/${cotizacionId}/pdf`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        if (!vivo) return;
        creada = URL.createObjectURL(blob);
        setUrl(creada);
      })
      .catch(() => vivo && setUrl(null));
    return () => { vivo = false; if (creada) URL.revokeObjectURL(creada); };
  }, [authFetch, cotizacionId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="file-text" size={16} className="text-brand" /> Cotización
          </h3>
          <div className="flex items-center gap-2">
            <button
              onClick={() => { const w = iframeRef.current?.contentWindow; if (w) { w.focus(); w.print(); } }}
              disabled={!url}
              className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              <Icon name="download" size={14} /> Imprimir / Guardar
            </button>
            <button onClick={onClose} aria-label="Cerrar" className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
          </div>
        </div>
        <div className="flex-1 overflow-auto bg-surface-2 p-3">
          {url === undefined ? <Loading /> : url === null ? <ErrorBox msg="No se pudo generar el PDF." /> : (
            <iframe ref={iframeRef} src={url} title="Cotización" className="mx-auto block h-[78vh] w-full max-w-[720px] border-0 bg-white shadow" />
          )}
        </div>
      </div>
    </div>
  );
}

/** Vuelve a poner en pie una cotización que se está muriendo. */
function AmpliarValidezModal({ numero, onClose, onConfirmar }: { numero: string; onClose: () => void; onConfirmar: (dias: number) => void }) {
  const [dias, setDias] = useState(15);
  const opciones = [15, 30, 45, 60];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-sm overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="clock" size={16} className="text-brand" /> Ampliar {numero}
          </h3>
          <button onClick={onClose} aria-label="Cerrar" className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>
        <div className="space-y-3 p-4">
          <p className="text-[13px] text-text-secondary">
            La nueva vigencia se cuenta <b>desde hoy</b>. El número y los precios de la cotización no cambian:
            si el cliente ya la tiene en la mano, le sigue sirviendo.
          </p>
          <div className="flex flex-wrap gap-2">
            {opciones.map((d) => (
              <button
                key={d}
                onClick={() => setDias(d)}
                className={`rounded-lg border px-3 py-1.5 text-[14px] font-semibold transition-colors ${
                  dias === d ? "border-brand bg-brand text-white" : "border-border-default text-text-secondary hover:bg-surface-2"
                }`}
              >
                {d} días
              </button>
            ))}
          </div>
          <p className="text-[13px] text-text-tertiary">
            Vencerá el {new Date(Date.now() + dias * 86_400_000).toLocaleDateString("es-CO", { dateStyle: "long" })}.
          </p>
        </div>
        <div className="flex justify-end gap-2 border-t border-border-subtle px-4 py-3">
          <button onClick={onClose} className="rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
          <button onClick={() => onConfirmar(dias)} className="rounded-lg bg-brand px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-hover">
            Ampliar validez
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Confirmación de anulación.
 *
 * Se pregunta porque no hay vuelta atrás: no existe «desanular», y la salida
 * para un cliente que se reanima es cotizar de nuevo. Se dice explícitamente
 * que el documento NO desaparece, que es lo que la gente asume al ver una X.
 */
function AnularCotizacionModal({ fila, onClose, onConfirmar }: {
  fila: CotizacionRow; onClose: () => void; onConfirmar: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="w-full max-w-sm overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary">
            <Icon name="alert-circle" size={16} className="text-error-text" /> Anular {fila.numero}
          </h3>
          <button onClick={onClose} aria-label="Cerrar" className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>
        <div className="space-y-3 p-4">
          <p className="text-[13px] text-text-secondary">
            La cotización de <b className="text-text-primary">{fila.cliente}</b> por <b className="text-text-primary">{money(fila.total)}</b> deja
            de poder convertirse en venta.
          </p>
          <p className="text-[13px] text-text-tertiary">
            No se borra: conserva su número y sigue en la lista como <b>Anulada</b>, porque la numeración es
            correlativa y el PDF ya está en manos del cliente. <b className="text-text-secondary">No se puede deshacer</b> —
            si el cliente vuelve, se cotiza de nuevo.
          </p>
        </div>
        <div className="flex justify-end gap-2 border-t border-border-subtle px-4 py-3">
          <button onClick={onClose} className="rounded-lg border border-border-default px-3 py-2 text-[14px] font-semibold text-text-secondary hover:bg-surface-2">Cancelar</button>
          <button onClick={onConfirmar} className="rounded-lg bg-error px-4 py-2 text-[14px] font-semibold text-white hover:opacity-90">
            Anular cotización
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Factura · representación gráfica (imprimible) ───────────────────────── */

type Representacion = {
  empresa: { razonSocial: string; nit: string; dv: string | null; direccion: string | null; telefono: string | null; email: string | null; logoUrl: string | null; ambiente: string } | null;
  numeroFiscal: string; fecha: string; estado: string;
  adquiriente: { nombre: string; documento: string; tipoDoc: string | null; direccion: string | null; telefono: string | null; email: string | null };
  lineas: { nombre: string; sku: string; cantidad: string; precioUnitario: string; descuento: string; ivaTarifa: string; ivaValor: string; total: string }[];
  subtotal: string; descuentoTotal: string; impuestoTotal: string; total: string;
  retenciones: { nombre: string; tipo: string; codigoDian: string | null; base: string; tarifa: string; valor: string }[];
  retencionTotal: string; netoAPagar: string;
  pagos: { metodo: string; monto: string }[];
  dian: { estado: string | null; cufe: string | null; esContingencia: boolean; resolucion: { numero: string; prefijo: string; desde: number; hasta: number; vigenteDesde: string; vigenteHasta: string } | null; qrUrl: string | null };
};

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
}

/** HTML autocontenido de la factura para el iframe de vista previa / impresión. */
function facturaHTML(d: Representacion, formato: "tirilla" | "carta"): string {
  const emp = d.empresa;
  const fecha = new Date(d.fecha).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" });
  const qr = d.dian.qrUrl ? `https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(d.dian.qrUrl)}` : "";
  const pagos = d.pagos.map((p) => `${esc(p.metodo)} ${money(p.monto)}`).join(", ") || "—";
  const emisorNit = emp ? `${esc(emp.nit)}${emp.dv ? "-" + esc(emp.dv) : ""}` : "";
  // Retenciones del comprador: se imprimen DESPUÉS del total, porque el total
  // es el valor del documento ante la DIAN y el neto es lo que el cliente gira.
  const hayRetenciones = (d.retenciones?.length ?? 0) > 0;
  const pctRet = (t: string) => (Number(t) * 100).toFixed(2).replace(/\.?0+$/, "");
  const retenciones = hayRetenciones
    ? d.retenciones
        .map((r) => `<div class="r"><span>${esc(r.nombre)} (${pctRet(r.tarifa)}%)</span><span>- ${money(r.valor)}</span></div>`)
        .join("") + `<div class="r b"><span>NETO A PAGAR</span><span>${money(d.netoAPagar)}</span></div>`
    : "";
  const retencionesCarta = hayRetenciones
    ? d.retenciones
        .map((r) => `<div class="r"><span>${esc(r.nombre)} (${pctRet(r.tarifa)}%)</span><span>- ${money(r.valor)}</span></div>`)
        .join("") + `<div class="r grand"><span>NETO A PAGAR</span><span>${money(d.netoAPagar)}</span></div>`
    : "";

  if (formato === "tirilla") {
    const lineas = d.lineas.map((l) => `
      <div class="li">${esc(l.cantidad)} × ${esc(l.nombre)}</div>
      <div class="r muted">IVA ${Math.round(Number(l.ivaTarifa) * 100)}%<span class="tot">${money(l.total)}</span></div>`).join("");
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      @page { size: 80mm auto; margin: 3mm; }
      * { box-sizing: border-box; }
      body { width: 74mm; margin: 0; font-family: 'Courier New', monospace; font-size: 11px; color: #000; }
      .c { text-align: center; } .r { display:flex; justify-content:space-between; } .b { font-weight: 700; }
      .muted { color:#333; font-size:10px; } .tot { font-weight:700; color:#000; }
      .hr { border-top: 1px dashed #000; margin: 5px 0; } .li { margin-top:3px; }
      .big { font-size: 14px; } .cufe { word-break: break-all; font-size: 8px; text-align:center; }
      h1 { font-size: 13px; margin: 0; } img { image-rendering: pixelated; }
    </style></head><body>
      ${emp?.logoUrl ? `<div class="c"><img src="${esc(emp.logoUrl)}" alt="" style="max-width:44mm;max-height:18mm"></div>` : ""}
      <div class="c b"><h1>${esc(emp?.razonSocial ?? "")}</h1></div>
      <div class="c">NIT ${emisorNit}</div>
      ${emp?.direccion ? `<div class="c">${esc(emp.direccion)}</div>` : ""}
      ${emp?.telefono ? `<div class="c">Tel ${esc(emp.telefono)}</div>` : ""}
      <div class="hr"></div>
      <div class="c b">FACTURA ELECTRÓNICA DE VENTA</div>
      <div class="c b big">${esc(d.numeroFiscal)}</div>
      <div>Fecha: ${esc(fecha)}</div>
      <div>Cliente: ${esc(d.adquiriente.nombre)}</div>
      <div>${esc(d.adquiriente.tipoDoc ?? "")} ${esc(d.adquiriente.documento)}</div>
      <div class="hr"></div>
      ${lineas}
      <div class="hr"></div>
      <div class="r"><span>Subtotal</span><span>${money(d.subtotal)}</span></div>
      <div class="r"><span>IVA</span><span>${money(d.impuestoTotal)}</span></div>
      <div class="r b big"><span>TOTAL</span><span>${money(d.total)}</span></div>
      ${retenciones}
      <div class="hr"></div>
      <div>Pago: ${pagos}</div>
      <div class="hr"></div>
      <div class="c">CUFE</div>
      <div class="cufe">${esc(d.dian.cufe ?? "—")}</div>
      ${qr ? `<div class="c"><img src="${qr}" width="120" height="120" alt="QR DIAN"></div>` : ""}
      ${d.dian.resolucion ? `<div class="c muted">Resolución DIAN ${esc(d.dian.resolucion.numero)}<br>Del ${d.dian.resolucion.desde} al ${d.dian.resolucion.hasta}</div>` : ""}
      <div class="c muted">${d.dian.esContingencia ? "CONTINGENCIA · " : ""}${esc(emp?.ambiente ?? "")}</div>
      <div class="c muted">Representación impresa de la factura electrónica</div>
    </body></html>`;
  }

  // Carta
  const filas = d.lineas.map((l) => `<tr>
    <td>${esc(l.cantidad)}</td><td>${esc(l.nombre)}<div class="sku">${esc(l.sku)}</div></td>
    <td class="n">${money(l.precioUnitario)}</td><td class="n">${Math.round(Number(l.ivaTarifa) * 100)}%</td>
    <td class="n">${money(l.total)}</td></tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: letter; margin: 14mm; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: Arial, Helvetica, sans-serif; font-size: 12px; color:#18181b; }
    .head { display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid #18181b; padding-bottom:10px; }
    .emp h1 { font-size:18px; margin:0 0 2px; } .emp div { color:#52525b; font-size:11px; }
    .doc { text-align:right; } .doc .num { font-size:20px; font-weight:800; } .doc .tag { display:inline-block; background:#f4f4f5; border-radius:4px; padding:2px 8px; font-size:11px; margin-top:4px; }
    .parties { display:flex; justify-content:space-between; gap:20px; margin:14px 0; }
    .box { flex:1; background:#fafafa; border:1px solid #e4e4e7; border-radius:8px; padding:10px; }
    .box .t { font-size:10px; text-transform:uppercase; letter-spacing:.05em; color:#71717a; margin-bottom:4px; }
    table { width:100%; border-collapse:collapse; margin-top:6px; }
    th { background:#18181b; color:#fff; font-size:10px; text-transform:uppercase; padding:7px 8px; text-align:left; }
    td { padding:7px 8px; border-bottom:1px solid #eee; vertical-align:top; } .n { text-align:right; } .sku { color:#a1a1aa; font-size:10px; }
    th.n { text-align:right; }
    .tot { margin-top:12px; margin-left:auto; width:250px; }
    .tot .r { display:flex; justify-content:space-between; padding:3px 0; }
    .tot .grand { border-top:2px solid #18181b; margin-top:4px; padding-top:6px; font-size:16px; font-weight:800; }
    .foot { display:flex; justify-content:space-between; align-items:center; gap:16px; margin-top:16px; border-top:1px solid #e4e4e7; padding-top:12px; }
    .cufe { font-family:monospace; font-size:9px; word-break:break-all; color:#3f3f46; } .muted { color:#71717a; font-size:10px; }
  </style></head><body>
    <div class="head">
      <div class="emp">
        ${emp?.logoUrl ? `<img src="${esc(emp.logoUrl)}" alt="" style="max-height:56px;max-width:220px;margin-bottom:6px;display:block">` : ""}
        <h1>${esc(emp?.razonSocial ?? "")}</h1>
        <div>NIT ${emisorNit}</div>${emp?.direccion ? `<div>${esc(emp.direccion)}</div>` : ""}
        ${emp?.telefono ? `<div>Tel ${esc(emp.telefono)}</div>` : ""}${emp?.email ? `<div>${esc(emp.email)}</div>` : ""}
      </div>
      <div class="doc"><div class="muted">Factura electrónica de venta</div>
        <div class="num">${esc(d.numeroFiscal)}</div>
        <div class="tag">${esc(d.dian.estado ?? d.estado)}</div>
        <div class="muted" style="margin-top:4px">${esc(fecha)}</div>
      </div>
    </div>
    <div class="parties">
      <div class="box"><div class="t">Cliente</div>
        <div><strong>${esc(d.adquiriente.nombre)}</strong></div>
        <div>${esc(d.adquiriente.tipoDoc ?? "")} ${esc(d.adquiriente.documento)}</div>
        ${d.adquiriente.direccion ? `<div>${esc(d.adquiriente.direccion)}</div>` : ""}
      </div>
      <div class="box"><div class="t">Pago</div><div>${pagos}</div>
        <div class="muted" style="margin-top:4px">Estado: ${esc(d.estado)}</div>
      </div>
    </div>
    <table><thead><tr><th>Cant</th><th>Descripción</th><th class="n">V. Unit</th><th class="n">IVA</th><th class="n">Total</th></tr></thead>
      <tbody>${filas}</tbody></table>
    <div class="tot">
      <div class="r"><span>Subtotal</span><span>${money(d.subtotal)}</span></div>
      ${Number(d.descuentoTotal) > 0 ? `<div class="r"><span>Descuento</span><span>- ${money(d.descuentoTotal)}</span></div>` : ""}
      <div class="r"><span>IVA</span><span>${money(d.impuestoTotal)}</span></div>
      <div class="r grand"><span>TOTAL</span><span>${money(d.total)}</span></div>
      ${retencionesCarta}
    </div>
    <div class="foot">
      <div>${qr ? `<img src="${qr}" width="110" height="110" alt="QR DIAN">` : ""}</div>
      <div style="flex:1">
        <div class="muted">CUFE</div><div class="cufe">${esc(d.dian.cufe ?? "—")}</div>
        ${d.dian.resolucion ? `<div class="muted" style="margin-top:6px">Resolución DIAN ${esc(d.dian.resolucion.numero)} · numeración del ${d.dian.resolucion.desde} al ${d.dian.resolucion.hasta}</div>` : ""}
        <div class="muted">${d.dian.esContingencia ? "Emitida en CONTINGENCIA · " : ""}Ambiente ${esc(emp?.ambiente ?? "")} · Representación impresa de la factura electrónica</div>
      </div>
    </div>
  </body></html>`;
}

/** Texto que se comparte con el cliente: lleva el CUFE y el enlace de verificación. */
function mensajeFactura(d: Representacion): string {
  return [
    `${d.empresa?.razonSocial ?? "Ferretería"} · Factura electrónica ${d.numeroFiscal}`,
    `Total: ${money(d.total)}`,
    d.dian.cufe ? `CUFE: ${d.dian.cufe}` : "",
    d.dian.qrUrl ? `Verifique su factura ante la DIAN: ${d.dian.qrUrl}` : "",
    "¡Gracias por su compra!",
  ].filter(Boolean).join("\n");
}

/**
 * Envío de la factura al cliente por WhatsApp o correo.
 *
 * Está en un hook porque lo usan DOS sitios —el modal de la representación y el
 * panel de detalle de la lista— y lo que no se puede duplicar es el respaldo:
 * si el backend todavía no tiene canal configurado (adaptador mock), hay que
 * abrirle a la persona el WhatsApp o el correo para que lo mande a mano, y no
 * dejarla creyendo que salió.
 */
function useEnvioFactura(facturaId: string, data: Representacion | null | undefined) {
  const { authFetch } = useAuth();
  const [envio, setEnvio] = useState<{ tone: "ok" | "info"; text: string } | null>(null);
  const [enviando, setEnviando] = useState<"" | "email" | "whatsapp">("");

  const enviar = useCallback(async (canal: "email" | "whatsapp") => {
    if (!data) return;
    const mensaje = mensajeFactura(data);
    const digitos = (data.adquiriente.telefono ?? "").replace(/\D/g, "");
    const waTo = digitos ? (digitos.length === 10 ? `57${digitos}` : digitos) : "";
    const manual = canal === "email"
      ? `mailto:${data.adquiriente.email ?? ""}?subject=${encodeURIComponent(`Factura ${data.numeroFiscal} · ${data.empresa?.razonSocial ?? ""}`)}&body=${encodeURIComponent(mensaje)}`
      : `https://wa.me/${waTo}?text=${encodeURIComponent(mensaje)}`;

    setEnviando(canal); setEnvio(null);
    try {
      const res = await authFetch(`/ventas/${facturaId}/enviar`, { method: "POST", body: JSON.stringify({ canal }) });
      const d = res.ok ? await res.json() : null;
      if (d?.ok && !d.simulado) {
        setEnvio({ tone: "ok", text: `Enviado por ${canal === "email" ? "correo" : "WhatsApp"} a ${d.destino}` });
      } else {
        window.open(manual, "_blank");
        setEnvio({ tone: "info", text: "Envío automático no configurado — se abrió para enviarlo manualmente." });
      }
    } catch {
      window.open(manual, "_blank");
      setEnvio({ tone: "info", text: "Se abrió el canal para enviarlo manualmente." });
    } finally { setEnviando(""); }
  }, [authFetch, facturaId, data]);

  return { envio, enviando, enviar };
}

function FacturaModal({ facturaId, onClose }: { facturaId: string; onClose: () => void }) {
  const api = useApi();
  const [data, setData] = useState<Representacion | null | undefined>(undefined);
  const [formato, setFormato] = useState<"tirilla" | "carta">("carta");
  const { envio, enviando, enviar } = useEnvioFactura(facturaId, data);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => { void api<Representacion>(`/ventas/${facturaId}/representacion`).then(setData).catch(() => setData(null)); }, [api, facturaId]);
  const html = data ? facturaHTML(data, formato) : "";

  function imprimir() {
    const w = iframeRef.current?.contentWindow;
    if (w) { w.focus(); w.print(); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-surface shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
          <h3 className="flex items-center gap-2 text-[14px] font-bold text-text-primary"><Icon name="receipt" size={16} className="text-brand" /> Factura</h3>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border border-border-default p-0.5">
              {(["carta", "tirilla"] as const).map((f) => (
                <button key={f} onClick={() => setFormato(f)} className={`rounded-md px-2.5 py-1 text-[13px] font-semibold transition-colors ${formato === f ? "bg-brand text-white" : "text-text-secondary hover:bg-surface-2"}`}>{f === "carta" ? "Carta" : "Tirilla 80mm"}</button>
              ))}
            </div>
            <button onClick={imprimir} disabled={!data} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50"><Icon name="download" size={14} /> Imprimir / PDF</button>
            <button onClick={onClose} className="text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
          </div>
        </div>
        <div className="flex-1 overflow-auto bg-surface-2 p-3">
          {data === undefined ? <Loading /> : !data ? <ErrorBox msg="No se pudo cargar la factura." /> : (
            <iframe ref={iframeRef} srcDoc={html} title="Factura" className={`mx-auto block border-0 bg-white shadow ${formato === "tirilla" ? "w-[320px]" : "w-full max-w-[720px]"}`} style={{ height: formato === "tirilla" ? "70vh" : "78vh" }} />
          )}
        </div>
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-4 py-2.5">
            <span className="text-[12px] text-text-tertiary">
              {envio
                ? <span className={envio.tone === "ok" ? "font-semibold text-success-text" : "text-text-secondary"}>{envio.tone === "ok" ? "✓ " : ""}{envio.text}</span>
                : <>Enviar al cliente{data.adquiriente.telefono ? ` · Tel ${data.adquiriente.telefono}` : ""}{data.adquiriente.email ? ` · ${data.adquiriente.email}` : ""}</>}
            </span>
            <div className="flex items-center gap-2">
              <button onClick={() => void enviar("whatsapp")} disabled={enviando !== ""} className="flex items-center gap-1.5 rounded-lg border border-border-default px-3 py-1.5 text-[13px] font-semibold text-text-secondary hover:bg-surface-2 disabled:opacity-50">
                {enviando === "whatsapp" ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="message-circle" size={14} className="text-success-text" />} WhatsApp
              </button>
              <button onClick={() => void enviar("email")} disabled={enviando !== ""} className="flex items-center gap-1.5 rounded-lg border border-border-default px-3 py-1.5 text-[13px] font-semibold text-text-secondary hover:bg-surface-2 disabled:opacity-50">
                {enviando === "email" ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="mail" size={14} className="text-brand" />} Correo
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Administración · Usuarios y roles ───────────────────────── */

type UsuarioRow = { id: string; email: string; nombre: string; activo: boolean; roles: string[]; cajaAsignada: { id: string; nombre: string; fondoBase: string | number; bodega: { nombre: string } } | null; telefonoWhatsapp: string | null };
type RolItem = { id: string; nombre: string; descripcion: string | null };

/**
 * Teléfono de WhatsApp de un usuario, editable en la misma fila.
 *
 * Va aquí y no en una pantalla aparte porque es un dato de una línea que se
 * descubre tarde: el usuario ya existe y un día hay que darle acceso al bot.
 * Mientras esté vacío, ese número entra al agente como invitado de solo
 * consulta y no puede ajustar stock ni ver nada interno.
 */
function TelefonoWhatsapp({ usuario, onGuardado }: { usuario: UsuarioRow; onGuardado: () => void }) {
  const { authFetch } = useAuth();
  const [editando, setEditando] = useState(false);
  const [valor, setValor] = useState(usuario.telefonoWhatsapp ?? "");
  const [error, setError] = useState<string | null>(null);

  async function guardar() {
    setError(null);
    try {
      const res = await authFetch(`/usuarios/${usuario.id}`, {
        method: "PATCH",
        body: JSON.stringify({ telefonoWhatsapp: valor.trim() }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setEditando(false);
      onGuardado();
    } catch (e) {
      setError(mensajeDeError(e, "No se pudo guardar el teléfono."));
    }
  }

  if (!editando) {
    return (
      <button
        onClick={() => { setValor(usuario.telefonoWhatsapp ?? ""); setEditando(true); }}
        className="text-[13px] text-brand hover:underline"
        title="Vincular este usuario con el bot de WhatsApp"
      >
        {usuario.telefonoWhatsapp ?? "Vincular"}
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <input
          autoFocus
          inputMode="tel"
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void guardar();
            if (e.key === "Escape") setEditando(false);
          }}
          placeholder="573001234567"
          className="w-36 rounded-md border border-border-default bg-surface px-2 py-1 text-[13px] outline-none focus:border-border-focus"
        />
        <BotonAccion onClick={guardar} className="rounded-md border border-border px-2 py-1 text-[12px] hover:bg-surface-2">
          Guardar
        </BotonAccion>
        <button onClick={() => { setEditando(false); setError(null); }} className="text-text-tertiary hover:text-text-primary">
          <Icon name="x" size={14} />
        </button>
      </div>
      {error && <span className="text-[12px] text-error-text">{error}</span>}
    </div>
  );
}

function UsuariosView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [usuarios, setUsuarios] = useState<UsuarioRow[] | null>(null);
  const [roles, setRoles] = useState<RolItem[]>([]);
  const [cajas, setCajas] = useState<Caja[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ email: "", nombre: "", password: "", rol: "CAJERO", cajaAsignadaId: "", fondoBase: "", telefonoWhatsapp: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  useEffect(() => { void api<UsuarioRow[]>("/usuarios").then(setUsuarios).catch(() => setUsuarios([])); }, [api, reload]);
  useEffect(() => {
    void api<RolItem[]>("/usuarios/roles").then(setRoles).catch(() => {});
    void api<Caja[]>("/cajas").then((cs) => { setCajas(cs); setF((s) => ({ ...s, cajaAsignadaId: cs[0]?.id ?? "" })); }).catch(() => {});
  }, [api]);

  const esCajero = f.rol === "CAJERO";
  const cajaSel = cajas.find((c) => c.id === f.cajaAsignadaId);

  async function crear(e: React.FormEvent) {
    e.preventDefault();
    if (!f.email.trim() || !f.nombre.trim() || f.password.length < 8) { setMsg({ ok: false, text: "Correo, nombre y contraseña (mín. 8) son obligatorios." }); return; }
    setBusy(true); setMsg(null);
    try {
      const body: Record<string, unknown> = { email: f.email.trim(), nombre: f.nombre.trim(), password: f.password, rol: f.rol };
      if (f.telefonoWhatsapp.trim()) body.telefonoWhatsapp = f.telefonoWhatsapp.trim();
      if (esCajero && f.cajaAsignadaId) {
        body.cajaAsignadaId = f.cajaAsignadaId;
        if (f.fondoBase !== "") body.fondoBase = Number(f.fondoBase) || 0;
      }
      const res = await authFetch("/usuarios", { method: "POST", body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `Usuario ${f.nombre} creado.` });
      setF((s) => ({ ...s, email: "", nombre: "", password: "", fondoBase: "", telefonoWhatsapp: "" }));
      setReload((n) => n + 1);
    } catch (e2) {
      setMsg({ ok: false, text: `No se pudo crear: ${(e2 as Error).message}` });
    } finally { setBusy(false); }
  }

  async function toggleActivo(u: UsuarioRow) {
    try {
      const res = await authFetch(`/usuarios/${u.id}`, { method: "PATCH", body: JSON.stringify({ activo: !u.activo }) });
      if (res.ok) setReload((n) => n + 1);
    } catch { /* noop */ }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "user-plus"} size={14} /> {open ? "Cerrar" : "Nuevo usuario"}
        </button>
      } />
      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Nuevo usuario" icon="user-plus">
          <form onSubmit={crear} className="flex flex-col gap-4 p-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL}>Correo *</label>
                <input className={FIELD} type="email" value={f.email} onChange={set("email")} placeholder="maria@ferreteria.local" />
              </div>
              <div>
                <label className={LABEL}>Nombre *</label>
                <input className={FIELD} value={f.nombre} onChange={set("nombre")} placeholder="María Cajera" />
              </div>
              <div>
                <label className={LABEL}>Contraseña * (mín. 8)</label>
                <input className={FIELD} type="text" value={f.password} onChange={set("password")} placeholder="Clave inicial" />
              </div>
              <div>
                <label className={LABEL}>Rol</label>
                <select className={FIELD} value={f.rol} onChange={set("rol")}>
                  {roles.map((r) => <option key={r.id} value={r.nombre}>{r.nombre}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={LABEL}>WhatsApp (opcional)</label>
                <input className={FIELD} inputMode="tel" value={f.telefonoWhatsapp} onChange={set("telefonoWhatsapp")} placeholder="573001234567" />
                <p className="mt-1 text-[12px] text-text-tertiary">
                  Vincula este usuario con el bot: escribiendo desde ese número atiende con SUS permisos.
                  Sin teléfono, quien escriba entra como invitado de solo consulta.
                </p>
              </div>
            </div>
            {esCajero && (
              <div className="rounded-lg border border-border-subtle bg-canvas p-3">
                <p className="mb-3 flex items-center gap-1.5 text-[13px] font-semibold text-text-secondary"><Icon name="wallet" size={14} className="text-brand" /> Caja que abrirá este cajero</p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className={LABEL}>Caja asignada</label>
                    <select className={FIELD} value={f.cajaAsignadaId} onChange={set("cajaAsignadaId")}>
                      <option value="">— Sin caja fija —</option>
                      {cajas.map((c) => <option key={c.id} value={c.id}>{c.nombre} · {c.bodega.nombre}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className={LABEL}>Base de efectivo (con cuánto abre)</label>
                    <input className={FIELD} type="number" min="0" step="any" value={f.fondoBase} onChange={set("fondoBase")} placeholder={cajaSel ? String(Number(cajaSel.fondoBase)) : "200000"} disabled={!f.cajaAsignadaId} />
                  </div>
                </div>
                <p className="mt-2 text-[12px] text-text-tertiary">El cajero solo podrá abrir esta caja, con esta base. No podrá elegir otra ni cambiar el monto.</p>
              </div>
            )}
            {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Crear usuario
            </button>
          </form>
        </SheetCard>
      )}
      <Card title="Usuarios" icon="users">
        {!usuarios ? <Loading /> : usuarios.length === 0 ? <Empty text="Sin usuarios." /> : (
          <Table
            cols={[{ key: "nombre", label: "Usuario" }, { key: "rol", label: "Rol" }, { key: "caja", label: "Caja asignada" }, { key: "wa", label: "WhatsApp" }, { key: "estado", label: "Estado", badge: true }, { key: "acc", label: "", align: "right" }]}
            rows={usuarios.map((u) => ({
              nombre: <div><span className="font-semibold text-text-primary">{u.nombre}</span><span className="block text-[12px] text-text-tertiary">{u.email}</span></div>,
              rol: (u.roles[0] ?? "—"),
              caja: u.cajaAsignada ? `${u.cajaAsignada.nombre} · ${money(u.cajaAsignada.fondoBase)}` : "—",
              wa: <TelefonoWhatsapp usuario={u} onGuardado={() => setReload((n) => n + 1)} />,
              estado: u.activo ? "Activo" : "Inactivo",
              acc: <button onClick={() => void toggleActivo(u)} className="text-[12px] font-semibold text-brand hover:underline">{u.activo ? "Desactivar" : "Activar"}</button>,
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Administración · Auditoría (bitácora inmutable) ───────────────────────── */

type AuditItem = {
  id: string;
  accion: string;
  entidad: string;
  entidadId: string | null;
  usuarioId: string | null;
  usuarioEmail: string | null;
  usuarioNombre: string | null;
  ip: string | null;
  detalle: { metodo?: string; ruta?: string; email?: string; motivo?: string } | null;
  creadoEn: string;
};
type AuditResp = { total: number; limit: number; offset: number; items: AuditItem[] };
type VerifResp = { ok: boolean; total: number; verificadas: number; rota?: { id: string; motivo: string } };

/** Tono del chip de acción de auditoría. */
function accionTone(a: string): string {
  if (/FALLIDO|ELIMINAR|ANULAR/.test(a)) return "bg-error-soft text-error-text";
  if (/CREAR|LOGIN$|ABRIR/.test(a)) return "bg-success-soft text-success-text";
  if (/CERRAR|LOGOUT|RECIBIR|PAGAR|ENVIAR|TRANSMITIR/.test(a)) return "bg-warning-soft text-warning-text";
  return "bg-surface-2 text-text-secondary";
}

const ACCIONES_FILTRO = ["", "CREAR", "ACTUALIZAR", "ELIMINAR", "ANULAR", "CERRAR", "ABRIR", "RECIBIR", "PAGAR", "ENVIAR", "TRANSMITIR", "LOGIN", "LOGIN_FALLIDO", "LOGOUT"];

/* ─────────────────── Salud del sistema (Administración) ─────────────────── */

type NivelSalud = "ok" | "aviso" | "alerta";
type Chequeo = { clave: string; titulo: string; nivel: NivelSalud; resumen: string; detalle?: Record<string, unknown> };
type SaludResp = { nivel: NivelSalud; verificadoEn: string; chequeos: Chequeo[] };

const NIVEL_UI: Record<NivelSalud, { icon: string; chip: string; card: string; texto: string }> = {
  ok: { icon: "check", chip: "bg-success-soft text-success-text", card: "border-border-subtle", texto: "Todo en orden" },
  aviso: { icon: "alert-triangle", chip: "bg-warning-soft text-warning-text", card: "border-warning-soft", texto: "Hay cosas que vigilar" },
  alerta: { icon: "siren", chip: "bg-error-soft text-error-text", card: "border-error-soft", texto: "Requiere atención hoy" },
};

const ICONO_CHEQUEO: Record<string, string> = {
  backup: "layers", kardex: "boxes", dian: "file-signature",
  auditoria: "shield-check", cartera: "hand-coins", turnos: "wallet", disco: "gauge",
};

function SaludView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [data, setData] = useState<SaludResp | null>(null);
  const [err, setErr] = useState<number | null>(null);
  const [cargando, setCargando] = useState(false);
  const [abierto, setAbierto] = useState<string | null>(null);

  const cargar = useCallback(() => {
    setCargando(true); setErr(null);
    api<SaludResp>("/salud/sistema")
      .then(setData)
      .catch((e) => setErr(Number(String(e.message)) || 500))
      .finally(() => setCargando(false));
  }, [api]);

  useEffect(() => { cargar(); }, [cargar]);

  const ui = data ? NIVEL_UI[data.nivel] : null;
  const problemas = data?.chequeos.filter((c) => c.nivel !== "ok") ?? [];

  return (
    <div className="space-y-4">
      <PageHead pathname={pathname} actions={
        <button onClick={cargar} disabled={cargando} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
          {cargando ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="repeat" size={14} />} Revisar ahora
        </button>
      } />

      {err === 403 && <div className="rounded-lg bg-warning-soft px-4 py-3 text-[14px] text-warning-text">Esta pantalla requiere el permiso <b>config.administrar</b>.</div>}
      {err !== null && err !== 403 && <div className="rounded-lg bg-error-soft px-4 py-3 text-[14px] text-error-text">No se pudo consultar el estado del sistema.</div>}

      {!data && err === null && <Loading />}

      {data && ui && (
        <>
          <div className={`flex items-start gap-3 rounded-xl px-4 py-3.5 text-[14px] ${ui.chip}`}>
            <Icon name={ui.icon} size={19} className="mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold">{ui.texto}</p>
              <p className="mt-0.5 opacity-90">
                {problemas.length === 0
                  ? `Los ${data.chequeos.length} chequeos pasaron.`
                  : `${problemas.length} de ${data.chequeos.length} chequeos necesitan revisión: ${problemas.map((p) => p.titulo).join(", ")}.`}
                {" "}Verificado {new Date(data.verificadoEn).toLocaleString("es-CO")}.
              </p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.chequeos.map((c) => {
              const cu = NIVEL_UI[c.nivel];
              const tieneDetalle = !!c.detalle && Object.keys(c.detalle).length > 0;
              return (
                <div key={c.clave} className={`rounded-xl border bg-surface p-4 ${cu.card}`}>
                  <div className="flex items-start gap-2.5">
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${cu.chip}`}>
                      <Icon name={ICONO_CHEQUEO[c.clave] ?? "activity"} size={17} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="text-[14px] font-bold text-text-primary">{c.titulo}</h3>
                        <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${cu.chip}`}>{c.nivel}</span>
                      </div>
                      <p className="mt-1 text-[13px] leading-relaxed text-text-secondary">{c.resumen}</p>
                      {tieneDetalle && (
                        <button onClick={() => setAbierto(abierto === c.clave ? null : c.clave)} className="mt-2 text-[12px] font-semibold text-brand hover:underline">
                          {abierto === c.clave ? "Ocultar detalle" : "Ver detalle"}
                        </button>
                      )}
                    </div>
                  </div>
                  {tieneDetalle && abierto === c.clave && (
                    <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-canvas p-2.5 text-[12px] leading-relaxed text-text-secondary">
                      {JSON.stringify(c.detalle, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/* ─────────────────── WhatsApp · agente IA (Administración) ─────────────────── */

/*
  Esta pantalla NO incrusta el panel HTML que trae `@s4gk/wa-agent`: consume su
  API (`/wa-admin/api/*`) y pinta el resultado con los componentes del ERP.

  El motivo es la sesión. El ERP autentica con un Bearer que vive en el cliente,
  y un `<iframe>` no lo manda: la página del panel respondería 401, y aunque se
  colara, sus propias llamadas internas irían igual de desnudas. Consumir la API
  desde aquí reusa `authFetch` —incluido el refresco del token— y de paso la
  pantalla se ve como el resto del sistema.
*/

type EstadoAgente = {
  provider: { model: string; ready: boolean };
  transports: { name: string; ready: boolean; detail?: Record<string, unknown> | null }[];
  connection: { transport: string; connected: boolean; qrDataUrl: string | null } | null;
};

type EventoWa = {
  id: string;
  accion: string;
  creadoEn: string;
  detalle: Record<string, unknown> | null;
};

/** Etiqueta legible de cada llave del `detail` del transporte. */
const DETALLE_WA: Record<string, string> = {
  enabled: "Habilitado",
  hasPhoneNumberId: "Número configurado",
  hasWebhookSecret: "Secreto de webhook",
  requireSignature: "Firma exigida",
  hasApiKey: "Credencial de API",
  baseUrl: "Servidor",
  apiVersion: "Versión de API",
};

/**
 * Saca de una fila de auditoría lo que le importa a quien mira la pantalla.
 *
 * Por la tabla pasan DOS cosas distintas con la misma entidad: lo que el agente
 * decidió hacer (trae `resumen`) y el golpe HTTP del webhook (trae el cuerpo que
 * mandó el proveedor). El segundo es el que deja ver el mensaje que acaba de
 * escribir una persona, así que se desentierra el texto en vez de mostrar un
 * `POST /whatsapp/webhook` que no dice nada.
 */
function leerEventoWa(e: EventoWa): { tipo: "accion" | "entrante" | "webhook"; titulo: string; pie: string } {
  const d = (e.detalle ?? {}) as Record<string, any>;
  if (typeof d.resumen === "string") {
    return { tipo: "accion", titulo: d.resumen, pie: `${e.accion}${d.via ? ` · vía ${d.via}` : ""}` };
  }
  const msg = d.body?.message ?? d.body?.messages?.[0];
  const texto = msg?.text?.body ?? msg?.kapso?.content;
  if (typeof texto === "string" && texto.trim()) {
    const de = String(msg?.from ?? "").replace(/\D/g, "");
    return { tipo: "entrante", titulo: texto, pie: de ? `de +${de}` : "mensaje entrante" };
  }
  return { tipo: "webhook", titulo: "Evento del proveedor", pie: String(d.ruta ?? e.accion) };
}

const EVENTO_UI: Record<string, { icon: string; chip: string }> = {
  accion: { icon: "zap", chip: "bg-brand-soft text-brand" },
  entrante: { icon: "message-square", chip: "bg-success-soft text-success-text" },
  webhook: { icon: "activity", chip: "bg-surface-2 text-text-tertiary" },
};

function WhatsappView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [estado, setEstado] = useState<EstadoAgente | null>(null);
  const [eventos, setEventos] = useState<EventoWa[] | null>(null);
  const [err, setErr] = useState<number | null>(null);
  const [cargando, setCargando] = useState(false);
  const [to, setTo] = useState("");
  const [texto, setTexto] = useState("");
  const [envio, setEnvio] = useState<{ ok: boolean; text: string } | null>(null);
  const [enviando, setEnviando] = useState(false);

  const cargar = useCallback(() => {
    setCargando(true); setErr(null);
    // El estado manda: si no se puede leer, la pantalla no tiene nada que decir.
    // La actividad es accesoria y se calla si falla (pide `auditoria.leer`, que
    // no todo administrador del agente tiene por qué tener).
    api<EstadoAgente>("/wa-admin/api/status")
      .then(setEstado)
      .catch((e) => setErr(Number(String(e.message)) || 500))
      .finally(() => setCargando(false));
    api<{ items: EventoWa[] }>("/auditoria?entidad=whatsapp&limit=25")
      .then((r) => setEventos(r.items))
      .catch(() => setEventos([]));
  }, [api]);

  useEffect(() => { cargar(); }, [cargar]);

  async function enviarPrueba(e: React.FormEvent) {
    e.preventDefault();
    const numero = to.replace(/\D/g, "");
    if (!numero) { setEnvio({ ok: false, text: "Escribe el número con indicativo, p. ej. 573001234567." }); return; }
    setEnviando(true); setEnvio(null);
    try {
      const r = await api<{ ok: boolean; error?: string }>("/wa-admin/api/test", {
        method: "POST",
        body: JSON.stringify({ to: numero, text: texto.trim() || undefined }),
      });
      setEnvio(r.ok
        ? { ok: true, text: `Enviado a +${numero}.` }
        : { ok: false, text: r.error ?? "No se pudo enviar." });
      if (r.ok) setTexto("");
    } catch (e) {
      // 409 = el transporte aceptó la orden pero WhatsApp la rechazó. El caso
      // habitual no es una avería: es la ventana de 24 h.
      const code = Number(String((e as Error).message));
      setEnvio({
        ok: false,
        text: code === 409
          ? "WhatsApp rechazó el envío. Fuera de la ventana de 24 h solo entran plantillas aprobadas: pide que te escriban primero."
          : "No se pudo enviar el mensaje de prueba.",
      });
    } finally { setEnviando(false); }
  }

  const kapso = estado?.transports.find((t) => t.name === "kapso") ?? estado?.transports[0] ?? null;
  const vivo = !!estado?.provider.ready && !!kapso?.ready;

  return (
    <div className="space-y-4">
      <PageHead pathname={pathname} actions={
        <button onClick={cargar} disabled={cargando} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
          {cargando ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="repeat" size={14} />} Actualizar
        </button>
      } />

      {err === 403 && <div className="rounded-lg bg-warning-soft px-4 py-3 text-[14px] text-warning-text">Esta pantalla requiere el permiso <b>config.administrar</b>.</div>}
      {err === 503 && <div className="rounded-lg bg-warning-soft px-4 py-3 text-[14px] text-warning-text">El agente no está configurado: falta <b>OPENAI_API_KEY</b> en el servidor.</div>}
      {err !== null && err !== 403 && err !== 503 && <div className="rounded-lg bg-error-soft px-4 py-3 text-[14px] text-error-text">No se pudo consultar el estado del agente.</div>}

      {!estado && err === null && <Loading />}

      {estado && (
        <>
          <div className={`flex items-start gap-3 rounded-xl px-4 py-3.5 text-[14px] ${vivo ? "bg-success-soft text-success-text" : "bg-warning-soft text-warning-text"}`}>
            <Icon name={vivo ? "check" : "alert-triangle"} size={19} className="mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold">{vivo ? "El agente está contestando" : "El agente no puede contestar"}</p>
              <p className="mt-0.5 opacity-90">
                {vivo
                  ? `Modelo ${estado.provider.model} sobre el transporte ${kapso?.name}. Responde consultas de catálogo, existencias, precios y cartera, y prepara ajustes de inventario para que una persona los confirme.`
                  : "Revisa abajo qué pieza está sin credenciales: sin modelo o sin transporte, los mensajes entran pero no salen."}
              </p>
            </div>
          </div>

          {/* `items-start`: sin él la tarjeta del modelo se estira hasta la altura
              de la del transporte —que lleva la tabla de credenciales— y queda con
              medio recuadro vacío debajo. */}
          <section className="grid items-start gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border-subtle bg-surface p-4">
              <div className="flex items-center gap-2.5">
                <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${estado.provider.ready ? "bg-brand-soft text-brand" : "bg-warning-soft text-warning-text"}`}>
                  <Icon name="sparkles" size={17} />
                </span>
                <div>
                  <h3 className="text-[14px] font-bold text-text-primary">Modelo</h3>
                  <p className="text-[13px] text-text-tertiary">{estado.provider.model}</p>
                </div>
                <span className={`ml-auto rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${estado.provider.ready ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                  {estado.provider.ready ? "listo" : "sin credencial"}
                </span>
              </div>
            </div>

            {estado.transports.map((t) => (
              <div key={t.name} className="rounded-xl border border-border-subtle bg-surface p-4">
                <div className="flex items-center gap-2.5">
                  <span className={`flex h-9 w-9 items-center justify-center rounded-lg ${t.ready ? "bg-success-soft text-success-text" : "bg-warning-soft text-warning-text"}`}>
                    <Icon name="message-circle" size={17} />
                  </span>
                  <div>
                    <h3 className="text-[14px] font-bold text-text-primary">Transporte · {t.name}</h3>
                    <p className="text-[13px] text-text-tertiary">Canal por el que entran y salen los mensajes</p>
                  </div>
                  <span className={`ml-auto rounded px-1.5 py-0.5 text-[11px] font-semibold uppercase ${t.ready ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                    {t.ready ? "conectado" : "sin credenciales"}
                  </span>
                </div>
                {t.detail && Object.keys(t.detail).length > 0 && (
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border-subtle pt-3 text-[13px]">
                    {Object.entries(t.detail).map(([k, v]) => (
                      <div key={k} className="flex items-center justify-between gap-2">
                        <dt className="text-text-tertiary">{DETALLE_WA[k] ?? k}</dt>
                        <dd className="truncate font-semibold text-text-secondary">
                          {typeof v === "boolean" ? (v ? "Sí" : "No") : String(v)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            ))}
          </section>

          {/* Solo Baileys (teléfono vinculado por QR) reporta conexión; con la API
              oficial no hay nada que vincular y el bloque no se pinta. */}
          {estado.connection && (
            <Card title={`Vinculación · ${estado.connection.transport}`} icon="phone">
              <div className="flex flex-col items-center gap-3 p-3 text-[14px] text-text-secondary">
                {estado.connection.connected
                  ? <p className="flex items-center gap-2 font-semibold text-success-text"><Icon name="check" size={16} /> Teléfono vinculado.</p>
                  : estado.connection.qrDataUrl
                    ? <><p>Escanea el código desde WhatsApp › Dispositivos vinculados.</p><img src={estado.connection.qrDataUrl} alt="Código QR de vinculación" className="h-56 w-56 rounded-lg border border-border-subtle bg-white p-2" /></>
                    : <p>Esperando el código de vinculación…</p>}
              </div>
            </Card>
          )}

          <Card title="Enviar un mensaje de prueba" icon="send">
            <form onSubmit={enviarPrueba} className="grid grid-cols-1 gap-3 p-2 sm:grid-cols-[220px_1fr_auto] sm:items-end">
              <div>
                <label className={lblCls}>Número (con indicativo)</label>
                <input className={inpCls} value={to} onChange={(e) => setTo(e.target.value)} placeholder="573001234567" inputMode="numeric" />
              </div>
              <div>
                <label className={lblCls}>Mensaje</label>
                <input className={inpCls} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="✅ Mensaje de prueba del agente de WhatsApp." />
              </div>
              <button type="submit" disabled={enviando || !vivo} className="flex h-[42px] items-center justify-center gap-1.5 rounded-lg bg-brand px-4 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
                {enviando ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="send" size={14} />} Enviar
              </button>
              <p className="text-[12px] leading-relaxed text-text-tertiary sm:col-span-3">
                Esto manda un mensaje SUELTO por el número de la empresa; no abre una conversación con el agente.
                WhatsApp solo acepta texto libre dentro de las 24 h siguientes al último mensaje de esa persona:
                fuera de esa ventana hace falta una plantilla aprobada.
              </p>
              {envio && (
                <div className={`rounded-lg px-3 py-2 text-[13px] sm:col-span-3 ${envio.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                  {envio.text}
                </div>
              )}
            </form>
          </Card>

          <Card
            title="Actividad reciente"
            icon="history"
            right={<span className="text-[12px] text-text-tertiary">Auditoría · entidad whatsapp</span>}
          >
            {eventos === null && <Loading />}
            {eventos?.length === 0 && (
              <p className="px-3 py-6 text-[14px] text-text-tertiary">
                Todavía no hay movimiento. Escríbele al número de la ferretería y vuelve a pulsar Actualizar.
              </p>
            )}
            {!!eventos?.length && (
              <ul className="divide-y divide-border-subtle">
                {eventos.map((e) => {
                  const v = leerEventoWa(e);
                  const ui = EVENTO_UI[v.tipo];
                  return (
                    <li key={e.id} className="flex items-start gap-3 px-3 py-2.5">
                      <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${ui.chip}`}>
                        <Icon name={ui.icon} size={14} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[14px] text-text-primary">{v.titulo}</p>
                        <p className="text-[12px] text-text-tertiary">{v.pie}</p>
                      </div>
                      <span className="shrink-0 text-[12px] text-text-tertiary">
                        {new Date(e.creadoEn).toLocaleString("es-CO", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

function AuditoriaView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [data, setData] = useState<AuditResp | null>(null);
  const [entidad, setEntidad] = useState("");
  const [accion, setAccion] = useState("");
  const [reload, setReload] = useState(0);
  const [verif, setVerif] = useState<VerifResp | null>(null);
  const [verificando, setVerificando] = useState(false);

  useEffect(() => {
    const qs = new URLSearchParams({ limit: "100" });
    if (entidad.trim()) qs.set("entidad", entidad.trim());
    if (accion) qs.set("accion", accion);
    void api<AuditResp>(`/auditoria?${qs.toString()}`).then(setData).catch(() => setData({ total: 0, limit: 0, offset: 0, items: [] }));
  }, [api, entidad, accion, reload]);

  async function verificar() {
    setVerificando(true); setVerif(null);
    try { setVerif(await api<VerifResp>("/auditoria/verificar")); }
    catch { setVerif({ ok: false, total: 0, verificadas: 0, rota: { id: "", motivo: "No se pudo verificar." } }); }
    finally { setVerificando(false); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <div className="flex items-center gap-2">
          <button onClick={() => setReload((n) => n + 1)} className="flex items-center gap-1.5 rounded-lg border border-border-subtle px-3 py-1.5 text-[13px] font-semibold text-text-secondary hover:bg-surface-2">
            <Icon name="clipboard-list" size={14} /> Actualizar
          </button>
          <button onClick={() => void verificar()} disabled={verificando} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
            {verificando ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="shield-check" size={14} />} Verificar integridad
          </button>
        </div>
      } />

      {verif && (
        <div className={`flex items-start gap-2 rounded-lg px-4 py-3 text-[14px] ${verif.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          <Icon name={verif.ok ? "shield-check" : "alert-triangle"} size={17} className="mt-0.5 shrink-0" />
          <div>
            {verif.ok ? (
              <><span className="font-semibold">Cadena íntegra.</span> Se verificaron {verif.verificadas} de {verif.total} registros; ninguno fue alterado ni borrado.</>
            ) : (
              <><span className="font-semibold">¡Integridad comprometida!</span> Se verificaron {verif.verificadas} de {verif.total} antes de la ruptura. {verif.rota?.motivo}{verif.rota?.id ? ` (registro ${verif.rota.id})` : ""}</>
            )}
          </div>
        </div>
      )}

      <Card title="Bitácora del sistema" icon="scroll-text">
        <div className="mb-3 flex flex-wrap items-end gap-3 p-2">
          <div className="flex-1 min-w-[160px]">
            <label className={LABEL}>Módulo / entidad</label>
            <input className={FIELD} value={entidad} onChange={(e) => setEntidad(e.target.value)} placeholder="ventas, inventario, auth…" />
          </div>
          <div className="min-w-[160px]">
            <label className={LABEL}>Acción</label>
            <select className={FIELD} value={accion} onChange={(e) => setAccion(e.target.value)}>
              {ACCIONES_FILTRO.map((a) => <option key={a || "todas"} value={a}>{a || "Todas"}</option>)}
            </select>
          </div>
          {data && <span className="pb-2 text-[13px] text-text-tertiary">{data.total} registro{data.total === 1 ? "" : "s"}</span>}
        </div>
        {!data ? <Loading /> : data.items.length === 0 ? <Empty text="Sin registros para el filtro." /> : (
          <Table
            cols={[
              { key: "fecha", label: "Fecha/hora" },
              { key: "usuario", label: "Usuario" },
              { key: "accion", label: "Acción" },
              { key: "entidad", label: "Entidad" },
              { key: "detalle", label: "Detalle" },
              { key: "ip", label: "IP" },
            ]}
            rows={data.items.map((it) => ({
              fecha: <span className="whitespace-nowrap text-text-secondary">{new Date(it.creadoEn).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "medium" })}</span>,
              usuario: it.usuarioEmail
                ? <div><span className="font-semibold text-text-primary">{it.usuarioNombre ?? it.usuarioEmail}</span><span className="block text-[12px] text-text-tertiary">{it.usuarioEmail}</span></div>
                : <span className="text-text-tertiary">—</span>,
              accion: <span className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold ${accionTone(it.accion)}`}>{it.accion}</span>,
              entidad: <div><span className="font-semibold text-text-secondary">{it.entidad}</span>{it.entidadId && <span className="block font-mono text-[11px] text-text-tertiary">{it.entidadId.slice(-8)}</span>}</div>,
              detalle: <span className="text-[13px] text-text-tertiary">{it.detalle?.motivo ?? it.detalle?.ruta ?? it.detalle?.email ?? "—"}</span>,
              ip: <span className="font-mono text-[12px] text-text-tertiary">{(it.ip ?? "—").replace(/^::ffff:/, "")}</span>,
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Administración · Seguridad (2FA) ───────────────────────── */

function SeguridadView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [activo, setActivo] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [codigo, setCodigo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const cargar = useCallback(() => {
    void api<{ activo: boolean }>("/auth/2fa/estado").then((r) => setActivo(r.activo)).catch(() => setActivo(false));
  }, [api]);
  useEffect(() => { cargar(); }, [cargar]);

  async function iniciar() {
    setBusy(true); setMsg(null);
    try { setSetup(await api<{ secret: string; otpauth: string }>("/auth/2fa/setup", { method: "POST" })); }
    catch { setMsg({ ok: false, text: "No se pudo generar el código QR." }); }
    finally { setBusy(false); }
  }

  async function activar() {
    if (codigo.length !== 6) { setMsg({ ok: false, text: "Ingresa el código de 6 dígitos." }); return; }
    setBusy(true); setMsg(null);
    try {
      await api("/auth/2fa/enable", { method: "POST", body: JSON.stringify({ codigo }) });
      setMsg({ ok: true, text: "¡2FA activado! A partir de ahora se pedirá el código al iniciar sesión." });
      setSetup(null); setCodigo(""); cargar();
    } catch { setMsg({ ok: false, text: "Código inválido. Revisa la hora de tu dispositivo e inténtalo de nuevo." }); }
    finally { setBusy(false); }
  }

  async function desactivar() {
    if (codigo.length !== 6) { setMsg({ ok: false, text: "Ingresa el código actual para desactivar." }); return; }
    setBusy(true); setMsg(null);
    try {
      await api("/auth/2fa/disable", { method: "POST", body: JSON.stringify({ codigo }) });
      setMsg({ ok: true, text: "2FA desactivado." });
      setCodigo(""); cargar();
    } catch { setMsg({ ok: false, text: "Código inválido." }); }
    finally { setBusy(false); }
  }

  const qrUrl = setup ? `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(setup.otpauth)}` : "";

  return (
    <>
      <PageHead pathname={pathname} />
      <Card title="Verificación en dos pasos (2FA)" icon="shield-check">
        <div className="flex flex-col gap-4 p-2">
          <div className="flex items-center gap-2 text-[14px]">
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-semibold ${activo ? "bg-success-soft text-success-text" : "bg-surface-2 text-text-secondary"}`}>
              <Icon name={activo ? "shield-check" : "shield-alert"} size={13} /> {activo === null ? "Cargando…" : activo ? "Activo" : "Inactivo"}
            </span>
            <span className="text-text-tertiary">Protege tu cuenta con un código temporal de tu teléfono, además de la contraseña.</span>
          </div>

          {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}

          {/* INACTIVO: activar */}
          {activo === false && !setup && (
            <button onClick={() => void iniciar()} disabled={busy} className="flex items-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="shield-check" size={15} />} Activar 2FA
            </button>
          )}

          {/* INACTIVO + setup en curso: QR + código */}
          {activo === false && setup && (
            <div className="flex flex-col gap-4 rounded-lg border border-border-subtle bg-canvas p-4 sm:flex-row sm:items-start">
              <div className="flex flex-col items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={qrUrl} alt="Código QR 2FA" width={180} height={180} className="rounded-lg bg-white p-2" />
                <span className="text-[11px] text-text-tertiary">Escanéalo con tu app</span>
              </div>
              <div className="flex-1">
                <p className="text-[13px] font-semibold text-text-secondary">1. Escanea el QR</p>
                <p className="mt-0.5 text-[12px] text-text-tertiary">Con Google Authenticator, Authy o Microsoft Authenticator.</p>
                <p className="mt-2 text-[13px] font-semibold text-text-secondary">O ingresa la clave manualmente:</p>
                <code className="mt-1 block break-all rounded bg-surface-2 px-2 py-1 font-mono text-[12px] text-text-primary">{setup.secret}</code>
                <p className="mt-3 text-[13px] font-semibold text-text-secondary">2. Ingresa el código que muestra la app</p>
                <div className="mt-1 flex items-center gap-2">
                  <input value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))} maxLength={6} inputMode="numeric" placeholder="123456" className={`${FIELD} max-w-[140px] tracking-[0.3em]`} />
                  <button onClick={() => void activar()} disabled={busy} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
                    {busy ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="check" size={14} />} Confirmar
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ACTIVO: desactivar */}
          {activo === true && (
            <div className="rounded-lg border border-border-subtle bg-canvas p-4">
              <p className="text-[13px] text-text-secondary">Para desactivar el 2FA, ingresa un código actual de tu app.</p>
              <div className="mt-2 flex items-center gap-2">
                <input value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))} maxLength={6} inputMode="numeric" placeholder="123456" className={`${FIELD} max-w-[140px] tracking-[0.3em]`} />
                <button onClick={() => void desactivar()} disabled={busy} className="flex items-center gap-1.5 rounded-lg border border-error/40 bg-error-soft px-3 py-2 text-[13px] font-semibold text-error-text hover:bg-error-soft/70 disabled:opacity-60">
                  {busy ? <Icon name="loader" size={14} className="animate-spin" /> : <Icon name="shield-alert" size={14} />} Desactivar 2FA
                </button>
              </div>
            </div>
          )}
        </div>
      </Card>
    </>
  );
}

/* ───────────────────────── Inventario · Toma física (RF-INV-09) ───────────────────────── */

type TomaRow = { id: string; numero: string; bodega: string; estado: string; items: number; nota: string | null; posteadaEn: string | null; creadoEn: string };
type TomaLinea = { id: string; productoId: string; cantidadSistema: string; cantidadContada: string | null; diferencia: string | null; ajusteMovimientoId: string | null; producto: { nombre: string; sku: string } };
type TomaDetalle = { id: string; numero: string; estado: string; nota: string | null; bodega: { nombre: string }; lineas: TomaLinea[] };

function TomaFisicaView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [data, setData] = useState<TomaRow[] | null>(null);
  const [reload, setReload] = useState(0);
  const [bodegas, setBodegas] = useState<{ id: string; nombre: string; codigo: string }[]>([]);
  const [bodegaId, setBodegaId] = useState("");
  const [sel, setSel] = useState<TomaDetalle | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api<TomaRow[]>("/inventario/tomas").then(setData).catch(() => setData([])); }, [api, reload]);
  useEffect(() => { void api<{ id: string; nombre: string; codigo: string }[]>("/inventario/bodegas").then((b) => { setBodegas(b); setBodegaId((v) => v || b[0]?.id || ""); }).catch(() => {}); }, [api]);

  async function crear() {
    if (!bodegaId) return;
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/inventario/tomas", { method: "POST", body: JSON.stringify({ bodegaId }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      const t = await res.json();
      setMsg({ ok: true, text: `Planilla ${t.numero} generada (${t.lineas.length} productos).` });
      setReload((n) => n + 1); setSel(t);
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <div className="flex items-center gap-2">
          <CampoBodega label={null} className={`${FIELD} max-w-[160px]`} bodegas={bodegas} value={bodegaId} onChange={setBodegaId} etiqueta={(b) => `${b.nombre} (${b.codigo})`} />
          <button onClick={() => void crear()} disabled={busy} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
            <Icon name={busy ? "loader" : "clipboard-list"} size={14} className={busy ? "animate-spin" : ""} /> Nueva toma
          </button>
        </div>
      } />
      {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
      <Card title="Tomas físicas" icon="clipboard-list">
        {!data ? <Loading /> : data.length === 0 ? <Empty text="Sin tomas. Genera una planilla con «Nueva toma»." /> : (
          <Table
            cols={[{ key: "num", label: "N°" }, { key: "bodega", label: "Bodega" }, { key: "items", label: "Productos", align: "right" }, { key: "fecha", label: "Fecha" }, { key: "estado", label: "Estado", badge: true }, { key: "acc", label: "", align: "right" }]}
            rows={data.map((t) => ({
              num: <span className="font-semibold text-text-primary">{t.numero}</span>,
              bodega: t.bodega, items: t.items,
              fecha: new Date(t.creadoEn).toLocaleDateString("es-CO"),
              estado: t.estado,
              acc: <button onClick={() => void api<TomaDetalle>(`/inventario/tomas/${t.id}`).then(setSel)} className="text-[12px] font-semibold text-brand hover:underline">{t.estado === "POSTEADA" ? "Ver" : "Contar"}</button>,
            }))}
          />
        )}
      </Card>
      {sel && <TomaContarModal toma={sel} onClose={() => setSel(null)} onChange={() => { setReload((n) => n + 1); void api<TomaDetalle>(`/inventario/tomas/${sel.id}`).then(setSel); }} />}
    </>
  );
}

function TomaContarModal({ toma, onClose, onChange }: { toma: TomaDetalle; onClose: () => void; onChange: () => void }) {
  const { authFetch } = useAuth();
  const posteada = toma.estado === "POSTEADA";
  const [conteo, setConteo] = useState<Record<string, string>>(() => Object.fromEntries(toma.lineas.map((l) => [l.productoId, l.cantidadContada != null ? String(Number(l.cantidadContada)) : ""])));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [filtro, setFiltro] = useState("");

  const lineas = toma.lineas.filter((l) => !filtro || l.producto.nombre.toLowerCase().includes(filtro.toLowerCase()) || l.producto.sku.toLowerCase().includes(filtro.toLowerCase()));
  const conDif = toma.lineas.filter((l) => conteo[l.productoId] !== "" && Number(conteo[l.productoId]) !== Number(l.cantidadSistema)).length;

  async function guardar(postear: boolean) {
    setBusy(true); setMsg(null);
    try {
      const lineasBody = Object.entries(conteo).filter(([, v]) => v !== "").map(([productoId, v]) => ({ productoId, cantidadContada: Number(v) }));
      const r1 = await authFetch(`/inventario/tomas/${toma.id}/contar`, { method: "PATCH", body: JSON.stringify({ lineas: lineasBody }) });
      if (!r1.ok) throw new Error((await r1.text()).slice(0, 160));
      if (postear) {
        const r2 = await authFetch(`/inventario/tomas/${toma.id}/postear`, { method: "POST" });
        if (!r2.ok) throw new Error((await r2.text()).slice(0, 160));
        setMsg({ ok: true, text: "Ajustes posteados al kardex." });
      } else {
        setMsg({ ok: true, text: "Conteo guardado." });
      }
      onChange();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/45 p-4" onClick={onClose}>
      <div className="my-4 flex w-full max-w-2xl flex-col gap-3 rounded-xl border border-border-subtle bg-surface p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <Icon name="clipboard-list" size={16} className="text-brand" />
          <h3 className="text-[15px] font-bold text-text-primary">Toma {toma.numero}</h3>
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badgeTone(toma.estado)}`}>{toma.estado}</span>
          <span className="text-[13px] text-text-tertiary">· {toma.bodega.nombre}</span>
          <button onClick={onClose} className="ml-auto text-text-tertiary hover:text-text-primary"><Icon name="x" size={18} /></button>
        </div>
        {!posteada && <p className="text-[12px] text-text-tertiary">Ingresa la cantidad física contada. Al postear, cada diferencia genera un ajuste en el kardex. Congela la bodega mientras cuentas.</p>}
        <input className={FIELD} value={filtro} onChange={(e) => setFiltro(e.target.value)} placeholder="Filtrar por nombre o SKU…" />
        <div className="max-h-[50vh] overflow-auto rounded-lg border border-border-subtle">
          <table className="w-full text-[14px]">
            <thead className="sticky top-0 bg-surface-2"><tr className="text-left text-[12px] uppercase tracking-wide text-text-tertiary">
              <th className="px-2 py-1.5">Producto</th><th className="px-2 py-1.5 text-right">Sistema</th><th className="px-2 py-1.5 text-right">Contado</th><th className="px-2 py-1.5 text-right">Dif.</th>
            </tr></thead>
            <tbody>
              {lineas.map((l) => {
                const c = conteo[l.productoId] ?? "";
                const dif = c === "" ? null : Number(c) - Number(l.cantidadSistema);
                return (
                  <tr key={l.id} className="border-t border-border-subtle">
                    <td className="px-2 py-1.5"><span className="font-medium text-text-primary">{l.producto.nombre}</span><span className="block font-mono text-[11px] text-text-tertiary">{l.producto.sku}</span></td>
                    <td className="px-2 py-1.5 text-right text-text-secondary">{Number(l.cantidadSistema)}</td>
                    <td className="px-2 py-1.5 text-right">
                      {posteada ? (l.cantidadContada != null ? Number(l.cantidadContada) : "—") : (
                        <input type="number" step="any" value={c} onChange={(e) => setConteo((s) => ({ ...s, [l.productoId]: e.target.value }))} className="w-20 rounded border border-border-default bg-surface px-1.5 py-1 text-right outline-none focus:border-border-focus" />
                      )}
                    </td>
                    <td className={`px-2 py-1.5 text-right font-semibold ${dif == null ? "text-text-tertiary" : dif === 0 ? "text-text-tertiary" : dif > 0 ? "text-success-text" : "text-error-text"}`}>{dif == null ? "—" : dif > 0 ? `+${dif}` : dif}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {msg && <div className={`rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>{msg.text}</div>}
        {!posteada && (
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-text-tertiary">{conDif} con diferencia</span>
            <div className="ml-auto flex gap-2">
              <button onClick={() => void guardar(false)} disabled={busy} className="rounded-lg border border-border-default px-3 py-2 text-[13px] font-semibold text-text-secondary hover:bg-surface-2 disabled:opacity-60">Guardar conteo</button>
              <button onClick={() => void guardar(true)} disabled={busy} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60"><Icon name={busy ? "loader" : "check"} size={14} className={busy ? "animate-spin" : ""} /> Postear ajustes</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Inventario · Mermas / averías (RF-INV-10) ───────────────────────── */

type MermaRow = { id: string; numero: string; bodega: string; causal: string; items: number; total: number | null; nota: string | null; creadoEn: string };
const CAUSALES = ["ROTURA", "VENCIMIENTO", "HURTO", "DETERIORO", "OTRO"];

function MermasView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch, can } = useAuth();
  const verCosto = can(PERM.INV_COST_READ);
  const [data, setData] = useState<MermaRow[] | null>(null);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [bodegas, setBodegas] = useState<{ id: string; nombre: string; codigo: string }[]>([]);
  const [bodegaId, setBodegaId] = useState("");
  const [causal, setCausal] = useState("ROTURA");
  const [nota, setNota] = useState("");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [lineas, setLineas] = useState<Array<{ producto: Producto; udmId: string; cantidad: string }>>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api<MermaRow[]>("/inventario/mermas").then(setData).catch(() => setData([])); }, [api, reload]);
  useEffect(() => { void api<{ id: string; nombre: string; codigo: string }[]>("/inventario/bodegas").then((b) => { setBodegas(b); setBodegaId((v) => v || b[0]?.id || ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, api]);

  function addLinea(p: Producto) {
    if (!lineas.some((l) => l.producto.id === p.id)) setLineas((s) => [...s, { producto: p, udmId: p.udms?.find((u) => u.esBase)?.udm?.id ?? "", cantidad: "1" }]);
    setQ(""); setResults([]);
  }

  async function crear() {
    if (!bodegaId) { setMsg({ ok: false, text: "Elige la bodega." }); return; }
    if (lineas.length === 0) { setMsg({ ok: false, text: "Agrega al menos un producto." }); return; }
    setBusy(true); setMsg(null);
    try {
      const body = { bodegaId, causal, nota: nota.trim() || undefined, lineas: lineas.map((l) => ({ productoId: l.producto.id, udmId: l.udmId, cantidad: Number(l.cantidad) })) };
      const res = await authFetch("/inventario/mermas", { method: "POST", body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await mensajeError(res));
      const m = await res.json();
      setMsg({ ok: true, text: `Merma ${m.numero} registrada; stock dado de baja.` });
      setLineas([]); setNota(""); setReload((n) => n + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Registrar merma"}
        </button>
      } />
      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Registrar merma / avería" icon="package-x">
          <div className="flex flex-col gap-4 p-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <CampoBodega label="Bodega *" bodegas={bodegas} value={bodegaId} onChange={setBodegaId} etiqueta={(b) => `${b.nombre} (${b.codigo})`} />
              <div><label className={LABEL}>Causal *</label><select className={FIELD} value={causal} onChange={(e) => setCausal(e.target.value)}>{CAUSALES.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
              <div><label className={LABEL}>Nota</label><input className={FIELD} value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Opcional" /></div>
            </div>
            <div className="relative">
              <label className={LABEL}>Agregar producto</label>
              <input className={FIELD} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre o SKU…" />
              {results.length > 0 && (
                <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                  {results.map((p) => (
                    <li key={p.id}><button type="button" onClick={() => addLinea(p)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2"><Icon name="package" size={14} className="text-brand" /><span className="flex-1 truncate">{p.nombre}</span><span className="text-[12px] text-text-tertiary">{p.sku}</span></button></li>
                  ))}
                </ul>
              )}
            </div>
            {lineas.length > 0 && (
              <div className="flex flex-col gap-2">
                {lineas.map((l, i) => (
                  <div key={l.producto.id} className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                    <Icon name="package-x" size={14} className="text-error-text" />
                    <span className="flex-1 truncate text-[14px] font-medium text-text-primary">{l.producto.nombre}</span>
                    <input type="number" min="0" step="any" value={l.cantidad} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, cantidad: e.target.value } : x))} className="w-20 rounded-md border border-border-default bg-surface px-2 py-1 text-right text-[14px] outline-none focus:border-border-focus" />
                    <select value={l.udmId} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, udmId: e.target.value } : x))} className="rounded-md border border-border-default bg-surface px-1.5 py-1 text-[12px] outline-none focus:border-border-focus">
                      {(l.producto.udms ?? []).map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}</option>)}
                    </select>
                    <button onClick={() => setLineas((s) => s.filter((_, j) => j !== i))} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                  </div>
                ))}
              </div>
            )}
            {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
            <button onClick={() => void crear()} disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-error-text px-4 py-2.5 text-[14px] font-semibold text-white hover:opacity-90 disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="package-x" size={15} />} Dar de baja (merma)
            </button>
          </div>
        </SheetCard>
      )}
      <Card title="Mermas registradas" icon="package-x">
        {!data ? <Loading /> : data.length === 0 ? <Empty text="Sin mermas registradas." /> : (
          <Table
            cols={[{ key: "num", label: "N°" }, { key: "bodega", label: "Bodega" }, { key: "causal", label: "Causal", badge: true }, { key: "items", label: "Ítems", align: "right" }, ...(verCosto ? [{ key: "total", label: "Valor perdido", align: "right" as const }] : []), { key: "fecha", label: "Fecha" }]}
            rows={data.map((m) => ({
              num: <span className="font-semibold text-text-primary">{m.numero}</span>,
              bodega: m.bodega,
              causal: m.causal,
              items: m.items,
              ...(verCosto ? { total: <span className="font-semibold text-error-text">{money(m.total ?? 0)}</span> } : {}),
              fecha: new Date(m.creadoEn).toLocaleDateString("es-CO"),
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Ventas · Promociones ───────────────────────── */

type PromoRow = {
  id: string; nombre: string; tipo: string; porcentaje: number | null;
  cantidadMinima: number | null; cantidadPaga: number | null;
  vigenteDesde: string; vigenteHasta: string; activa: boolean; vigente: boolean; objetivo: string;
};
const TIPOS_PROMO = [
  { v: "DESCUENTO", label: "Descuento simple (%)" },
  { v: "VOLUMEN", label: "Por volumen (≥ N und, %)" },
  { v: "NXM", label: "NxM (ej. 3x2)" },
  { v: "PRONTO_PAGO", label: "Pronto pago / contado (%)" },
];

function PromocionesView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [data, setData] = useState<PromoRow[] | null>(null);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ nombre: "", tipo: "DESCUENTO", porcentaje: "", cantidadMinima: "", cantidadPaga: "", vigenteDesde: "", vigenteHasta: "" });
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [prods, setProds] = useState<Producto[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  useEffect(() => { void api<PromoRow[]>("/promociones").then(setData).catch(() => setData([])); }, [api, reload]);
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, api]);

  const tipo = f.tipo;
  const usaPct = tipo === "DESCUENTO" || tipo === "VOLUMEN" || tipo === "PRONTO_PAGO";
  const usaMin = tipo === "VOLUMEN" || tipo === "NXM";
  const usaPaga = tipo === "NXM";

  async function crear() {
    if (!f.nombre.trim()) { setMsg({ ok: false, text: "Ponle un nombre a la promoción." }); return; }
    if (!f.vigenteDesde || !f.vigenteHasta) { setMsg({ ok: false, text: "Define la vigencia (desde/hasta)." }); return; }
    setBusy(true); setMsg(null);
    try {
      const body: Record<string, unknown> = { nombre: f.nombre.trim(), tipo, vigenteDesde: f.vigenteDesde, vigenteHasta: f.vigenteHasta, productoIds: prods.map((p) => p.id) };
      if (usaPct) body.porcentaje = Number(f.porcentaje);
      if (usaMin) body.cantidadMinima = Number(f.cantidadMinima);
      if (usaPaga) body.cantidadPaga = Number(f.cantidadPaga);
      const res = await authFetch("/promociones", { method: "POST", body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `Promoción "${f.nombre}" creada.` });
      setF({ nombre: "", tipo: "DESCUENTO", porcentaje: "", cantidadMinima: "", cantidadPaga: "", vigenteDesde: "", vigenteHasta: "" });
      setProds([]); setReload((n) => n + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  async function toggle(p: PromoRow) {
    try { const r = await authFetch(`/promociones/${p.id}`, { method: "PATCH", body: JSON.stringify({ activa: !p.activa }) }); if (r.ok) setReload((n) => n + 1); } catch { /* noop */ }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nueva promoción"}
        </button>
      } />
      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Nueva promoción" icon="gift">
          <div className="flex flex-col gap-4 p-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div><label className={LABEL}>Nombre *</label><input className={FIELD} value={f.nombre} onChange={set("nombre")} placeholder="Ej. Cemento 10% por volumen" /></div>
              <div><label className={LABEL}>Tipo</label><select className={FIELD} value={f.tipo} onChange={set("tipo")}>{TIPOS_PROMO.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}</select></div>
              {usaPct && <div><label className={LABEL}>Porcentaje (%)</label><input type="number" min="0" max="100" step="any" className={FIELD} value={f.porcentaje} onChange={set("porcentaje")} placeholder="10" /></div>}
              {usaMin && <div><label className={LABEL}>{usaPaga ? "N (lleva)" : "Cantidad mínima"}</label><input type="number" min="0" step="any" className={FIELD} value={f.cantidadMinima} onChange={set("cantidadMinima")} placeholder={usaPaga ? "3" : "5"} /></div>}
              {usaPaga && <div><label className={LABEL}>M (paga)</label><input type="number" min="0" step="any" className={FIELD} value={f.cantidadPaga} onChange={set("cantidadPaga")} placeholder="2" /></div>}
              <div><label className={LABEL}>Vigente desde *</label><input type="date" className={FIELD} value={f.vigenteDesde} onChange={set("vigenteDesde")} /></div>
              <div><label className={LABEL}>Vigente hasta *</label><input type="date" className={FIELD} value={f.vigenteHasta} onChange={set("vigenteHasta")} /></div>
            </div>
            <div className="relative">
              <label className={LABEL}>Productos objetivo (vacío = todos)</label>
              <input className={FIELD} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca productos para acotar la promo…" />
              {results.length > 0 && (
                <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                  {results.map((p) => (
                    <li key={p.id}><button type="button" onClick={() => { if (!prods.some((x) => x.id === p.id)) setProds((s) => [...s, p]); setQ(""); setResults([]); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2"><Icon name="package" size={14} className="text-brand" /><span className="flex-1 truncate">{p.nombre}</span><span className="text-[12px] text-text-tertiary">{p.sku}</span></button></li>
                  ))}
                </ul>
              )}
              {prods.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {prods.map((p) => <span key={p.id} className="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-1 text-[12px]">{p.nombre}<button onClick={() => setProds((s) => s.filter((x) => x.id !== p.id))} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={12} /></button></span>)}
                </div>
              )}
            </div>
            {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
            <button onClick={() => void crear()} disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="check" size={15} />} Crear promoción
            </button>
          </div>
        </SheetCard>
      )}
      <Card title="Promociones" icon="gift">
        {!data ? <Loading /> : data.length === 0 ? <Empty text="Sin promociones. Crea una con «Nueva promoción»." /> : (
          <Table
            cols={[{ key: "nombre", label: "Promoción" }, { key: "tipo", label: "Tipo" }, { key: "regla", label: "Regla" }, { key: "objetivo", label: "Aplica a" }, { key: "vig", label: "Vigencia" }, { key: "estado", label: "Estado", badge: true }, { key: "acc", label: "", align: "right" }]}
            rows={data.map((p) => ({
              nombre: <span className="font-semibold text-text-primary">{p.nombre}</span>,
              tipo: <span className="text-[13px] text-text-secondary">{p.tipo}</span>,
              regla: <span className="text-[13px] text-text-tertiary">{p.tipo === "NXM" ? `${p.cantidadMinima}x${p.cantidadPaga}` : p.tipo === "VOLUMEN" ? `≥${p.cantidadMinima} → ${p.porcentaje}%` : `${p.porcentaje}%`}</span>,
              objetivo: <span className="text-[13px] text-text-tertiary">{p.objetivo}</span>,
              vig: <span className="text-[12px] text-text-tertiary">{new Date(p.vigenteDesde).toLocaleDateString("es-CO")} – {new Date(p.vigenteHasta).toLocaleDateString("es-CO")}</span>,
              estado: p.vigente ? "Vigente" : p.activa ? "Activa (fuera de fecha)" : "Inactiva",
              acc: <button onClick={() => void toggle(p)} className="text-[12px] font-semibold text-brand hover:underline">{p.activa ? "Desactivar" : "Activar"}</button>,
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Reportes y analítica ───────────────────────── */

type RepVentas = {
  totales: { ventas: number; tickets: number; ticketPromedio: number; subtotal: number; impuestos: number };
  serie: { dia: string; total: number; tickets: number }[];
  metodos: { metodo: string; monto: number }[];
};
type RepMargen = {
  totales: { ingreso: number; costo: number; margen: number; margenPct: number };
  items: { productoId: string; sku: string; nombre: string; unidades: number; ingreso: number; costo: number; margen: number; margenPct: number }[];
};
type RepTop = { items: { productoId: string; sku: string; nombre: string; unidades: number; ingreso: number; tickets: number }[] };
type RepCartera = {
  totales: { total: number; vencido: number; corriente: number };
  porTramo: { tramo: string; saldo: number; cuentas: number }[];
  deudores: { terceroId: string; nombre: string; documento: string; saldo: number; cuentas: number }[];
};

const pct = (n: number) => `${(Number(n) || 0).toFixed(1)}%`;
const nfMil = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });

/** Selector de rango con presets rápidos. */
function RangoControl({ desde, hasta, onChange }: { desde: string; hasta: string; onChange: (d: string, h: string) => void }) {
  const preset = (dias: number) => {
    const h = new Date();
    const d = new Date(h.getTime() - (dias - 1) * 86400000);
    onChange(d.toISOString().slice(0, 10), h.toISOString().slice(0, 10));
  };
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div>
        <label className={LABEL}>Desde</label>
        <input type="date" className={`${FIELD} max-w-[150px]`} value={desde} onChange={(e) => onChange(e.target.value, hasta)} />
      </div>
      <div>
        <label className={LABEL}>Hasta</label>
        <input type="date" className={`${FIELD} max-w-[150px]`} value={hasta} onChange={(e) => onChange(desde, e.target.value)} />
      </div>
      <div className="flex gap-1 pb-0.5">
        {[["7d", 7], ["30d", 30], ["90d", 90]].map(([l, d]) => (
          <button key={l} onClick={() => preset(d as number)} className="rounded-md border border-border-subtle px-2 py-1.5 text-[12px] font-semibold text-text-secondary hover:bg-surface-2">{l}</button>
        ))}
      </div>
    </div>
  );
}

/** Gráfico de barras SVG dependency-free (ventas por día). */
function BarChart({ data }: { data: { label: string; value: number }[] }) {
  if (data.length === 0) return <Empty text="Sin datos en el rango." />;
  const max = Math.max(...data.map((d) => d.value), 1);
  const W = 720, H = 180, pad = 28, bw = (W - pad * 2) / data.length;
  const paso = Math.ceil(data.length / 12); // etiquetas espaciadas
  return (
    <div className="overflow-x-auto p-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[520px]" role="img" aria-label="Ventas por día">
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} x1={pad} x2={W - pad} y1={H - pad - f * (H - pad * 2)} y2={H - pad - f * (H - pad * 2)} className="stroke-border-subtle" strokeWidth={1} />
        ))}
        {data.map((d, i) => {
          const h = (d.value / max) * (H - pad * 2);
          const x = pad + i * bw;
          return (
            <g key={i}>
              <rect x={x + bw * 0.15} y={H - pad - h} width={bw * 0.7} height={h} rx={2} className="fill-brand" >
                <title>{d.label}: {money(d.value)}</title>
              </rect>
              {i % paso === 0 && (
                <text x={x + bw / 2} y={H - pad + 12} textAnchor="middle" className="fill-text-tertiary" style={{ fontSize: 9 }}>{d.label}</text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Estado de error/permiso común a los reportes. */
function ReporteError({ err }: { err: string }) {
  const sinPermiso = err === "403";
  return (
    <div className="flex items-start gap-2 rounded-lg bg-warning-soft px-4 py-3 text-[14px] text-warning-text">
      <Icon name="alert-triangle" size={16} className="mt-0.5 shrink-0" />
      {sinPermiso ? "No tienes permiso para ver reportes (requiere el permiso reportes.leer)." : "No se pudo cargar el reporte."}
    </div>
  );
}

/**
 * Descarga la tabla que acompaña. En Colombia el contador pide todo en Excel,
 * y un reporte que solo se puede mirar en pantalla obliga a volver a teclearlo.
 */
function BotonExportar({ nombre, cols, filas }: { nombre: string; cols: string[]; filas: (string | number)[][] }) {
  return (
    <button
      onClick={() => descargarArchivo(nombre, aCsv(cols, filas))}
      disabled={filas.length === 0}
      title="Descarga un CSV que Excel abre directo"
      className="flex items-center gap-1.5 rounded-lg border border-border-subtle px-2.5 py-1 text-[12px] font-semibold text-text-secondary hover:bg-surface-2 disabled:opacity-40"
    >
      <Icon name="download" size={13} /> Excel
    </button>
  );
}

function ReportesVentasView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [data, setData] = useState<RepVentas | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    const qs = new URLSearchParams();
    if (desde) qs.set("desde", desde); if (hasta) qs.set("hasta", hasta);
    setData(null); setErr("");
    void api<RepVentas>(`/reportes/ventas?${qs}`).then(setData).catch((e) => setErr((e as Error).message));
  }, [api, desde, hasta]);
  const t = data?.totales;
  return (
    <>
      <PageHead pathname={pathname} actions={<RangoControl desde={desde} hasta={hasta} onChange={(d, h) => { setDesde(d); setHasta(h); }} />} />
      {err ? <ReporteError err={err} /> : !data ? <Loading /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat icon="dollar-sign" label="Ventas del período" value={money(t!.ventas)} tone="brand" />
            <Stat icon="receipt" label="Tickets" value={nfMil.format(t!.tickets)} tone="accent" />
            <Stat icon="trending-up" label="Ticket promedio" value={money(t!.ticketPromedio)} tone="success" />
            <Stat icon="gauge" label="Impuestos (IVA/INC)" value={money(t!.impuestos)} tone="warning" />
          </div>
          <Card title="Ventas por día" icon="bar-chart-3" right={
            <BotonExportar nombre="ventas-por-dia.csv" cols={["fecha", "total"]} filas={data.serie.map((x) => [x.dia.slice(0, 10), x.total])} />
          }>
            <BarChart data={data.serie.map((s) => ({ label: new Date(s.dia).toLocaleDateString("es-CO", { day: "2-digit", month: "short" }), value: s.total }))} />
          </Card>
          <Card title="Por método de pago" icon="wallet" right={
            <BotonExportar nombre="ventas-por-metodo.csv" cols={["metodo", "monto"]} filas={data.metodos.map((m) => [m.metodo, m.monto])} />
          }>
            {data.metodos.length === 0 ? <Empty /> : (
              <Table
                cols={[{ key: "metodo", label: "Método" }, { key: "monto", label: "Monto", align: "right" }, { key: "part", label: "Participación", align: "right" }]}
                rows={data.metodos.map((m) => ({
                  metodo: <span className="font-semibold text-text-secondary">{m.metodo}</span>,
                  monto: money(m.monto),
                  part: pct(t!.ventas ? (m.monto / (data.metodos.reduce((a, b) => a + b.monto, 0) || 1)) * 100 : 0),
                }))}
              />
            )}
          </Card>
        </>
      )}
    </>
  );
}

function ReportesMargenView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { can } = useAuth();
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [data, setData] = useState<RepMargen | null>(null);
  const [err, setErr] = useState("");
  const verCosto = can(PERM.INV_COST_READ);
  useEffect(() => {
    const qs = new URLSearchParams({ limit: "100" });
    if (desde) qs.set("desde", desde); if (hasta) qs.set("hasta", hasta);
    setData(null); setErr("");
    void api<RepMargen>(`/reportes/margen?${qs}`).then(setData).catch((e) => setErr((e as Error).message));
  }, [api, desde, hasta]);
  const t = data?.totales;
  return (
    <>
      <PageHead pathname={pathname} actions={<RangoControl desde={desde} hasta={hasta} onChange={(d, h) => { setDesde(d); setHasta(h); }} />} />
      {err ? <ReporteError err={err} /> : !data ? <Loading /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat icon="dollar-sign" label="Ingreso (sin IVA)" value={money(t!.ingreso)} tone="brand" />
            {verCosto && <Stat icon="package" label="Costo" value={money(t!.costo)} tone="warning" />}
            <Stat icon="trending-up" label="Margen bruto" value={money(t!.margen)} tone="success" />
            <Stat icon="gauge" label="Margen %" value={pct(t!.margenPct)} tone="accent" />
          </div>
          <Card title="Rentabilidad por producto" icon="trending-up" right={
            <BotonExportar
              nombre="margen-por-producto.csv"
              cols={["sku", "producto", "unidades", "ingreso", ...(verCosto ? ["costo"] : []), "margen", "margen_pct"]}
              filas={data.items.map((i) => [i.sku, i.nombre, i.unidades, i.ingreso, ...(verCosto ? [i.costo] : []), i.margen, i.margenPct.toFixed(2)])}
            />
          }>
            <Table
              cols={[
                { key: "sku", label: "SKU" }, { key: "nombre", label: "Producto" },
                { key: "und", label: "Unidades", align: "right" }, { key: "ingreso", label: "Ingreso", align: "right" },
                ...(verCosto ? [{ key: "costo", label: "Costo", align: "right" as const }] : []),
                { key: "margen", label: "Margen", align: "right" }, { key: "pct", label: "%", align: "right" },
              ]}
              rows={data.items.map((i) => ({
                sku: <span className="font-mono text-[12px] text-text-tertiary">{i.sku}</span>,
                nombre: <span className="font-semibold text-text-primary">{i.nombre}</span>,
                und: nfMil.format(i.unidades),
                ingreso: money(i.ingreso),
                ...(verCosto ? { costo: money(i.costo) } : {}),
                margen: <span className={i.margen < 0 ? "text-error-text" : "text-text-primary"}>{money(i.margen)}</span>,
                pct: <span className={`font-semibold ${i.margenPct < 15 ? "text-warning-text" : "text-success-text"}`}>{pct(i.margenPct)}</span>,
              }))}
            />
          </Card>
        </>
      )}
    </>
  );
}

function ReportesTopView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [data, setData] = useState<RepTop | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    const qs = new URLSearchParams({ limit: "30" });
    if (desde) qs.set("desde", desde); if (hasta) qs.set("hasta", hasta);
    setData(null); setErr("");
    void api<RepTop>(`/reportes/top-productos?${qs}`).then(setData).catch((e) => setErr((e as Error).message));
  }, [api, desde, hasta]);
  const maxIng = data ? Math.max(...data.items.map((i) => i.ingreso), 1) : 1;
  return (
    <>
      <PageHead pathname={pathname} actions={<RangoControl desde={desde} hasta={hasta} onChange={(d, h) => { setDesde(d); setHasta(h); }} />} />
      {err ? <ReporteError err={err} /> : !data ? <Loading /> : (
        <Card title="Productos más vendidos (por ingreso)" icon="activity" right={
          <BotonExportar nombre="top-productos.csv" cols={["puesto", "sku", "producto", "unidades", "tickets", "ingreso"]} filas={data.items.map((i, idx) => [idx + 1, i.sku, i.nombre, i.unidades, i.tickets, i.ingreso])} />
        }>
          {data.items.length === 0 ? <Empty /> : (
            <Table
              cols={[{ key: "pos", label: "#" }, { key: "nombre", label: "Producto" }, { key: "und", label: "Unidades", align: "right" }, { key: "tickets", label: "Tickets", align: "right" }, { key: "ingreso", label: "Ingreso", align: "right" }]}
              rows={data.items.map((i, idx) => ({
                pos: <span className="font-mono text-text-tertiary">{idx + 1}</span>,
                nombre: <div><span className="font-semibold text-text-primary">{i.nombre}</span><span className="block font-mono text-[11px] text-text-tertiary">{i.sku}</span><span className="mt-1 block h-1 rounded-full bg-brand" style={{ width: `${Math.max((i.ingreso / maxIng) * 100, 3)}%` }} /></div>,
                und: nfMil.format(i.unidades),
                tickets: nfMil.format(i.tickets),
                ingreso: <span className="font-semibold">{money(i.ingreso)}</span>,
              }))}
            />
          )}
        </Card>
      )}
    </>
  );
}

function ReportesCarteraView({ pathname }: { pathname: string }) {
  const api = useApi();
  const [data, setData] = useState<RepCartera | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    void api<RepCartera>("/reportes/cartera").then(setData).catch((e) => setErr((e as Error).message));
  }, [api]);
  const maxTramo = data ? Math.max(...data.porTramo.map((t) => t.saldo), 1) : 1;
  const tramoTone: Record<string, string> = { corriente: "bg-success-text", "1-30": "bg-warning-text", "31-60": "bg-warning-text", "61-90": "bg-error-text", "90+": "bg-error-text" };
  return (
    <>
      <PageHead pathname={pathname} />
      {err ? <ReporteError err={err} /> : !data ? <Loading /> : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Stat icon="wallet" label="Cartera total" value={money(data.totales.total)} tone="brand" />
            <Stat icon="alert-triangle" label="Vencido" value={money(data.totales.vencido)} tone="warning" />
            <Stat icon="check" label="Al corriente" value={money(data.totales.corriente)} tone="success" />
          </div>
          <Card title="Antigüedad de saldos (aging)" icon="calendar" right={
            <BotonExportar nombre="cartera-aging.csv" cols={["tramo", "saldo", "cuentas"]} filas={data.porTramo.map((t) => [t.tramo, t.saldo, t.cuentas])} />
          }>
            <div className="flex flex-col gap-2 p-2">
              {data.porTramo.map((tr) => (
                <div key={tr.tramo} className="flex items-center gap-3">
                  <span className="w-20 shrink-0 text-[13px] font-semibold text-text-secondary">{tr.tramo === "corriente" ? "Corriente" : `${tr.tramo} días`}</span>
                  <div className="h-5 flex-1 overflow-hidden rounded bg-surface-2">
                    <div className={`h-full ${tramoTone[tr.tramo] ?? "bg-brand"}`} style={{ width: `${Math.max((tr.saldo / maxTramo) * 100, tr.saldo > 0 ? 3 : 0)}%` }} />
                  </div>
                  <span className="w-28 shrink-0 text-right text-[13px] font-semibold text-text-primary">{money(tr.saldo)}</span>
                  <span className="w-16 shrink-0 text-right text-[12px] text-text-tertiary">{tr.cuentas} ctas</span>
                </div>
              ))}
            </div>
          </Card>
          <Card title="Principales deudores" icon="users" right={
            <BotonExportar nombre="cartera-deudores.csv" cols={["cliente", "documento", "facturas", "saldo"]} filas={data.deudores.map((d) => [d.nombre, d.documento, d.cuentas, d.saldo])} />
          }>
            {data.deudores.length === 0 ? <Empty text="Sin cartera pendiente." /> : (
              <Table
                cols={[{ key: "nombre", label: "Cliente" }, { key: "ctas", label: "Facturas", align: "right" }, { key: "saldo", label: "Saldo", align: "right" }]}
                rows={data.deudores.map((d) => ({
                  nombre: <div><span className="font-semibold text-text-primary">{d.nombre}</span><span className="block font-mono text-[11px] text-text-tertiary">{d.documento}</span></div>,
                  ctas: nfMil.format(d.cuentas),
                  saldo: <span className="font-semibold">{money(d.saldo)}</span>,
                }))}
              />
            )}
          </Card>
        </>
      )}
    </>
  );
}

/* ───────────────────────── Compras · Órdenes de compra + recepciones ───────────────────────── */

type OcRow = { id: string; numero: string; proveedor: string; estado: string; total: string; items: number; recepciones: number; avance: number; creadoEn: string };
type LoteOc = { id: string; codigo: string; fechaVencimiento: string | null };
type OcLinea = { id: string; productoId: string; sku: string; nombre: string; udmId: string; udm: string; cantidad: string; cantidadRecibida: string; pendiente: string; costoUnitario: string; manejaLote?: boolean; manejaSerie?: boolean; lotes?: LoteOc[] };
type OcDetalle = { id: string; numero: string; estado: string; proveedor: { nombre: string }; lineas: OcLinea[] };
type OcLineaReq = { producto: Producto; udmId: string; cantidad: string; costo: string };

const estadoOcLabel = (e: string) => ({ EMITIDA: "Emitida", PARCIAL: "Parcial", RECIBIDA: "Recibida", ANULADA: "Anulada", BORRADOR: "Borrador" }[e] ?? e);

// Panel de recepción de una orden: captura cantidad recibida por línea, flete/
// descuento (van al costo) y si la compra genera cuenta por pagar (crédito).
function RecibirPanel({ orden, onCancel, onDone }: { orden: OcDetalle; onCancel: () => void; onDone: (text: string) => void }) {
  const { authFetch } = useAuth();
  const [cant, setCant] = useState<Record<string, string>>({});
  const [flete, setFlete] = useState("");
  const [descuento, setDescuento] = useState("");
  const [credito, setCredito] = useState(false);
  const [dias, setDias] = useState("30");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // Trazabilidad de lo que llega: a qué lote entra y con qué series.
  const [loteSel, setLoteSel] = useState<Record<string, string>>({});
  const [loteCodigo, setLoteCodigo] = useState<Record<string, string>>({});
  const [loteVence, setLoteVence] = useState<Record<string, string>>({});
  const [series, setSeries] = useState<Record<string, string>>({});
  const pendientes = orden.lineas.filter((l) => Number(l.pendiente) > 0);

  async function submit() {
    const lineas = Object.entries(cant)
      .filter(([, v]) => Number(v) > 0)
      .map(([ordenCompraLineaId, v]) => {
        const l = orden.lineas.find((x) => x.id === ordenCompraLineaId);
        const traza: Record<string, unknown> = {};
        if (l?.manejaLote) {
          const existente = loteSel[ordenCompraLineaId];
          if (existente) traza.loteId = existente;
          else traza.lote = {
            codigo: (loteCodigo[ordenCompraLineaId] ?? "").trim(),
            fechaVencimiento: loteVence[ordenCompraLineaId] || undefined,
          };
        }
        if (l?.manejaSerie) {
          traza.serieNumeros = (series[ordenCompraLineaId] ?? "")
            .split(/[\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean);
        }
        return { ordenCompraLineaId, cantidad: Number(v), ...traza };
      });
    if (lineas.length === 0) { setErr("Indica la cantidad recibida en al menos una línea."); return; }
    setBusy(true); setErr("");
    try {
      const res = await authFetch(`/compras/ordenes/${orden.id}/recibir`, {
        method: "POST",
        body: JSON.stringify({ lineas, flete: Number(flete) || 0, descuento: Number(descuento) || 0, generarCxP: credito, diasCredito: Number(dias) || 30 }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      const r = await res.json();
      onDone(`Recepción registrada (${money(r.neto)}). Stock ingresado al kardex${credito ? " y cuenta por pagar generada" : ""}. Orden ${estadoOcLabel(r.estadoOrden)}.`);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <Card title={`Recibir mercancía · ${orden.numero}`} icon="package-check" right={<button onClick={onCancel} className="text-[12px] font-semibold text-text-tertiary hover:text-brand">Cerrar</button>}>
      <div className="flex flex-col gap-3 p-2">
        <div className="flex items-center justify-between">
          <p className="text-[13px] text-text-secondary">Proveedor: <span className="font-semibold text-text-primary">{orden.proveedor.nombre}</span></p>
          <button type="button" onClick={() => setCant(Object.fromEntries(pendientes.map((l) => [l.id, l.pendiente])))} className="text-[12px] font-semibold text-brand hover:underline">Recibir todo lo pendiente</button>
        </div>
        <div className="flex flex-col gap-2">
          {pendientes.length === 0 ? <Empty text="No hay unidades pendientes por recibir." /> : pendientes.map((l) => {
            const recibiendo = Number(cant[l.id] ?? 0) > 0;
            const seriesEscritas = (series[l.id] ?? "").split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean).length;
            return (
              <div key={l.id} className="rounded-lg border border-border-subtle bg-canvas px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px] font-semibold text-text-primary">{l.nombre}</p>
                    <p className="text-[12px] text-text-tertiary">{l.sku} · pendiente {num(l.pendiente)} {l.udm} · costo {money(l.costoUnitario)}/{l.udm}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[12px] text-text-tertiary">Recibir</span>
                    <input type="number" min="0" max={Number(l.pendiente)} step="any" value={cant[l.id] ?? ""} onChange={(e) => setCant((s) => ({ ...s, [l.id]: e.target.value }))} placeholder="0" className="w-20 rounded-md border border-border-default bg-surface px-2 py-1 text-right text-[14px] outline-none focus:border-border-focus" />
                    <span className="w-10 text-[12px] text-text-tertiary">{l.udm}</span>
                  </div>
                </div>

                {recibiendo && l.manejaLote && (
                  <div className="mt-2 grid grid-cols-1 gap-2 border-t border-border-subtle pt-2 sm:grid-cols-3">
                    <div>
                      <label className={LABEL}>Lote que llega</label>
                      <select className={FIELD} value={loteSel[l.id] ?? ""} onChange={(e) => setLoteSel((s) => ({ ...s, [l.id]: e.target.value }))}>
                        <option value="">Lote nuevo…</option>
                        {(l.lotes ?? []).map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.codigo}{x.fechaVencimiento ? ` · vence ${new Date(x.fechaVencimiento).toLocaleDateString("es-CO")}` : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                    {!loteSel[l.id] && (
                      <>
                        <div>
                          <label className={LABEL}>Código del lote</label>
                          <input className={FIELD} value={loteCodigo[l.id] ?? ""} onChange={(e) => setLoteCodigo((s) => ({ ...s, [l.id]: e.target.value }))} placeholder="L-2026-08" />
                        </div>
                        <div>
                          <label className={LABEL}>Vence (opcional)</label>
                          <input type="date" className={FIELD} value={loteVence[l.id] ?? ""} onChange={(e) => setLoteVence((s) => ({ ...s, [l.id]: e.target.value }))} />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {recibiendo && l.manejaSerie && (
                  <div className="mt-2 border-t border-border-subtle pt-2">
                    <label className={LABEL}>Números de serie (uno por línea) · {seriesEscritas} escritos</label>
                    <textarea
                      rows={3}
                      className={`${FIELD} font-mono`}
                      value={series[l.id] ?? ""}
                      onChange={(e) => setSeries((s) => ({ ...s, [l.id]: e.target.value }))}
                      placeholder={"SN-000123\nSN-000124"}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className={LABEL}>Flete (entra al costo)</label>
            <input type="number" min="0" step="any" className={FIELD} value={flete} onChange={(e) => setFlete(e.target.value)} placeholder="0" />
          </div>
          <div>
            <label className={LABEL}>Descuento del proveedor</label>
            <input type="number" min="0" step="any" className={FIELD} value={descuento} onChange={(e) => setDescuento(e.target.value)} placeholder="0" />
          </div>
        </div>
        <label className="flex items-center gap-2 text-[14px] text-text-secondary">
          <input type="checkbox" checked={credito} onChange={(e) => setCredito(e.target.checked)} className="h-4 w-4 rounded border-border-default" />
          Compra a crédito — generar cuenta por pagar
          {credito && (
            <span className="ml-2 flex items-center gap-1 text-[13px] text-text-tertiary">plazo
              <input type="number" min="0" value={dias} onChange={(e) => setDias(e.target.value)} className="w-16 rounded-md border border-border-default bg-surface px-2 py-1 text-right text-[13px] outline-none focus:border-border-focus" /> días
            </span>
          )}
        </label>
        {err && <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text"><Icon name="alert-circle" size={15} className="mt-0.5 shrink-0" /> {err}</div>}
        <button onClick={() => void submit()} disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50">
          {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="package-check" size={15} />} Registrar recepción
        </button>
        <p className="text-[12px] text-text-tertiary">Cada recepción postea una ENTRADA al kardex y recalcula el costo promedio ponderado. Puedes recibir en varias entregas (backorder). Los productos con lote o serie se registran aquí mismo: así el FEFO del POS sabe de qué lote despachar y cada unidad queda identificada desde que entra.</p>
      </div>
    </Card>
  );
}

function ComprasView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [ordenes, setOrdenes] = useState<OcRow[] | null>(null);
  const [proveedores, setProveedores] = useState<Tercero[]>([]);
  const [bodegas, setBodegas] = useState<Bodega[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [provId, setProvId] = useState("");
  const [bodId, setBodId] = useState("");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [lineas, setLineas] = useState<OcLineaReq[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [recibir, setRecibir] = useState<OcDetalle | null>(null);

  useEffect(() => { void api<OcRow[]>("/compras/ordenes").then(setOrdenes).catch(() => setOrdenes([])); }, [api, reload]);
  useEffect(() => { void api<Tercero[]>("/gestion/terceros?rol=proveedor").then((p) => { setProveedores(p); setProvId(p[0]?.id ?? ""); }).catch(() => {}); }, [api]);
  useEffect(() => { void api<Bodega[]>("/inventario/bodegas").then((b) => { setBodegas(b); setBodId(b[0]?.id ?? ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, api]);

  function addLinea(p: Producto) {
    if (lineas.some((l) => l.producto.id === p.id)) { setQ(""); setResults([]); return; }
    const base = p.udms?.find((u) => u.esBase);
    setLineas((s) => [...s, { producto: p, udmId: base?.udm?.id ?? "", cantidad: "1", costo: String(p.costoPromedio ?? "") }]);
    setQ(""); setResults([]);
  }

  const totalOC = lineas.reduce((a, l) => a + (Number(l.cantidad) || 0) * (Number(l.costo) || 0), 0);

  async function crearOC(e: React.FormEvent) {
    e.preventDefault();
    if (!provId || !bodId) { setMsg({ ok: false, text: "Elige proveedor y bodega." }); return; }
    if (lineas.length === 0) { setMsg({ ok: false, text: "Agrega al menos un producto." }); return; }
    if (lineas.some((l) => !(Number(l.costo) > 0) || !(Number(l.cantidad) > 0))) { setMsg({ ok: false, text: "Cada línea necesita cantidad y costo mayores a 0." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/compras/ordenes", {
        method: "POST",
        body: JSON.stringify({ proveedorId: provId, bodegaId: bodId, lineas: lineas.map((l) => ({ productoId: l.producto.id, udmId: l.udmId, cantidad: Number(l.cantidad) || 0, costoUnitario: Number(l.costo) || 0 })) }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      const o = await res.json();
      setMsg({ ok: true, text: `Orden ${o.numero} creada por ${money(o.total)}.` });
      setLineas([]); setReload((n) => n + 1);
      setTimeout(() => { setOpen(false); setMsg(null); }, 1000);
    } catch (e2) { setMsg({ ok: false, text: `No se pudo crear: ${(e2 as Error).message}` }); }
    finally { setBusy(false); }
  }

  async function abrirRecibir(id: string) {
    setMsg(null);
    try { setRecibir(await api<OcDetalle>(`/compras/ordenes/${id}`)); } catch { setMsg({ ok: false, text: "No se pudo cargar la orden." }); }
  }

  const proveedorMax = proveedores.length;

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => { setOpen((v) => !v); setRecibir(null); }} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nueva orden"}
        </button>
      } />
      {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}

      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Nueva orden de compra" icon="clipboard-list">
          <form onSubmit={crearOC} className="flex flex-col gap-4 p-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL}>Proveedor</label>
                <select className={FIELD} value={provId} onChange={(e) => setProvId(e.target.value)}>
                  {proveedorMax === 0 && <option value="">Sin proveedores</option>}
                  {proveedores.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                </select>
              </div>
              <CampoBodega label="Bodega destino" bodegas={bodegas} value={bodId} onChange={setBodId} />
            </div>
            <div className="relative">
              <label className={LABEL}>Agregar producto</label>
              <input className={FIELD} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre o SKU…" />
              {results.length > 0 && (
                <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                  {results.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => addLinea(p)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                        <Icon name="package" size={14} className="text-brand" />
                        <span className="font-medium text-text-primary">{p.nombre}</span>
                        <span className="ml-auto text-[12px] text-text-tertiary">{p.sku}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {lineas.length > 0 && (
              <div className="flex flex-col gap-2">
                {lineas.map((l, i) => (
                  <div key={l.producto.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                    <Icon name="package" size={14} className="text-brand" />
                    <span className="min-w-[8rem] flex-1 truncate text-[14px] font-medium text-text-primary">{l.producto.nombre}</span>
                    <div className="flex items-center gap-1">
                      <span className="text-[12px] text-text-tertiary">Cant</span>
                      <input type="number" min="0" step="any" value={l.cantidad} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, cantidad: e.target.value } : x))} className="w-20 rounded-lg border border-border-default bg-surface px-2 py-1.5 text-right text-[14px] outline-none focus:border-border-focus" />
                    </div>
                    <select value={l.udmId} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, udmId: e.target.value } : x))} className="rounded-lg border border-border-default bg-surface px-2 py-1.5 text-[13px] outline-none focus:border-border-focus">
                      {(l.producto.udms ?? []).map((u) => <option key={u.udm.id} value={u.udm.id}>{u.udm.codigo}{u.esBase ? " (base)" : ""}</option>)}
                    </select>
                    <div className="flex items-center gap-1">
                      <span className="text-[12px] text-text-tertiary">Costo</span>
                      <input type="number" min="0" step="any" value={l.costo} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, costo: e.target.value } : x))} placeholder="0" className="w-24 rounded-lg border border-border-default bg-surface px-2 py-1.5 text-right text-[14px] outline-none focus:border-border-focus" />
                    </div>
                    <span className="w-24 text-right text-[13px] font-semibold text-text-secondary">{money((Number(l.cantidad) || 0) * (Number(l.costo) || 0))}</span>
                    <button type="button" onClick={() => setLineas((s) => s.filter((_, j) => j !== i))} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                  </div>
                ))}
                <div className="flex items-center justify-end gap-2 px-1 text-[14px]"><span className="text-text-tertiary">Total orden:</span> <span className="font-bold text-text-primary">{money(totalOC)}</span></div>
              </div>
            )}
            {msg && open && (
              <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
                <Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}
              </div>
            )}
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="clipboard-list" size={15} />} Crear orden de compra
            </button>
          </form>
        </SheetCard>
      )}

      {recibir && <RecibirPanel orden={recibir} onCancel={() => setRecibir(null)} onDone={(text) => { setRecibir(null); setMsg({ ok: true, text }); setReload((n) => n + 1); }} />}

      <Card title="Órdenes de compra" icon="clipboard-list">
        {!ordenes ? <Loading /> : ordenes.length === 0 ? <Empty text="Aún no hay órdenes de compra. Crea la primera con «Nueva orden»." /> : (
          <Table
            cols={[{ key: "num", label: "OC" }, { key: "prov", label: "Proveedor" }, { key: "items", label: "Ítems", align: "right" }, { key: "avance", label: "Recibido", align: "right" }, { key: "total", label: "Total", align: "right" }, { key: "estado", label: "Estado", badge: true }, { key: "acc", label: "", align: "right" }]}
            rows={ordenes.map((o) => ({
              num: <span className="font-semibold text-text-primary">{o.numero}</span>,
              prov: o.proveedor,
              items: num(o.items),
              avance: `${o.avance}%`,
              total: money(o.total),
              estado: estadoOcLabel(o.estado),
              acc: (o.estado === "RECIBIDA" || o.estado === "ANULADA")
                ? <span className="text-[12px] text-text-tertiary">—</span>
                : <button onClick={() => void abrirRecibir(o.id)} className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[13px] font-semibold text-white hover:bg-brand-hover"><Icon name="package-check" size={13} /> Recibir</button>,
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Compras · Cuentas por pagar ───────────────────────── */

type CxpRow = { id: string; proveedor: string; documento: string; ordenCompra: string | null; monto: string; saldo: string; estado: string; fechaVencimiento: string; diasVencido: number };

function CxpView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [data, setData] = useState<CxpRow[] | null>(null);
  const [reload, setReload] = useState(0);
  const [payId, setPayId] = useState("");
  const [monto, setMonto] = useState("");
  const [metodo, setMetodo] = useState("EFECTIVO");
  const [ref, setRef] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api<CxpRow[]>("/compras/cxp").then(setData).catch(() => setData([])); }, [api, reload]);

  const total = (data ?? []).reduce((a, c) => a + Number(c.saldo), 0);
  const vencido = (data ?? []).filter((c) => c.diasVencido > 0).reduce((a, c) => a + Number(c.saldo), 0);

  function abrirPago(c: CxpRow) { setPayId(c.id); setMonto(c.saldo); setMetodo("EFECTIVO"); setRef(""); setMsg(null); }

  async function pagar(id: string) {
    if (!(Number(monto) > 0)) { setMsg({ ok: false, text: "Indica el monto a pagar." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch(`/compras/cxp/${id}/pagar`, { method: "POST", body: JSON.stringify({ monto: Number(monto), metodo, referencia: ref || undefined }) });
      if (!res.ok) throw new Error(await mensajeError(res));
      const r = await res.json();
      setMsg({ ok: true, text: `Pago registrado. Saldo: ${money(r.saldo)} (${r.estado === "PAGADA" ? "Pagada" : "Parcial"}).` });
      setPayId(""); setMonto(""); setRef(""); setReload((n) => n + 1);
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageHead pathname={pathname} />
      {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}
      {data && (
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat icon="hand-coins" label="CxP total" value={money(total)} tone="warning" />
          <Stat icon="alert-triangle" label="Vencido" value={money(vencido)} tone="warning" />
          <Stat icon="truck" label="Cuentas" value={num((data ?? []).length)} tone="accent" />
        </section>
      )}
      <Card title="Cuentas por pagar a proveedores" icon="hand-coins">
        {!data ? <Loading /> : data.length === 0 ? <Empty text="No hay cuentas por pagar. Se generan al recibir una compra a crédito." /> : (
          <Table
            cols={[{ key: "prov", label: "Proveedor" }, { key: "oc", label: "OC" }, { key: "monto", label: "Monto", align: "right" }, { key: "saldo", label: "Saldo", align: "right" }, { key: "vence", label: "Vence" }, { key: "dias", label: "Días", align: "right" }, { key: "estado", label: "Estado", badge: true }, { key: "acc", label: "", align: "right" }]}
            rows={data.flatMap((c) => {
              const fila = {
                prov: <span className="font-semibold text-text-primary">{c.proveedor}</span>,
                oc: c.ordenCompra ?? "—",
                monto: money(c.monto),
                saldo: money(c.saldo),
                vence: new Date(c.fechaVencimiento).toLocaleDateString("es-CO"),
                dias: c.diasVencido > 0 ? `+${c.diasVencido}` : "—",
                estado: c.estado === "PAGADA" ? "Pagada" : c.estado === "PARCIAL" ? "Parcial" : c.diasVencido > 0 ? "Vencida" : "Pendiente",
                acc: c.estado === "PAGADA"
                  ? <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-success-text"><Icon name="check" size={13} /> Pagada</span>
                  : <button onClick={() => abrirPago(c)} className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[13px] font-semibold text-white hover:bg-brand-hover"><Icon name="hand-coins" size={13} /> Pagar</button>,
              };
              if (payId !== c.id) return [fila];
              const formRow = {
                prov: (
                  <div className="flex flex-wrap items-center gap-2 py-1">
                    <div className="flex items-center gap-1"><span className="text-[12px] text-text-tertiary">Monto</span>
                      <input type="number" min="0" step="any" value={monto} onChange={(e) => setMonto(e.target.value)} className="w-28 rounded-md border border-border-default bg-surface px-2 py-1 text-right text-[14px] outline-none focus:border-border-focus" /></div>
                    <select value={metodo} onChange={(e) => setMetodo(e.target.value)} className="rounded-md border border-border-default bg-surface px-2 py-1 text-[13px] outline-none focus:border-border-focus">
                      <option value="EFECTIVO">Efectivo</option><option value="TRANSFERENCIA">Transferencia</option><option value="CHEQUE">Cheque</option><option value="DATAFONO">Datáfono</option><option value="OTRO">Otro</option>
                    </select>
                    <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Referencia (opc.)" className="w-40 rounded-md border border-border-default bg-surface px-2 py-1 text-[13px] outline-none focus:border-border-focus" />
                    <button onClick={() => void pagar(c.id)} disabled={busy} className="inline-flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50">{busy ? <Icon name="loader" size={13} className="animate-spin" /> : <Icon name="check" size={13} />} Confirmar</button>
                    <button onClick={() => setPayId("")} className="text-[12px] font-semibold text-text-tertiary hover:text-brand">Cancelar</button>
                  </div>
                ),
                oc: "", monto: "", saldo: "", vence: "", dias: "", estado: "", acc: "",
              };
              return [fila, formRow];
            })}
          />
        )}
      </Card>
    </>
  );
}

/* ───────────────────────── Compras · Devoluciones a proveedor (nota débito) ───────────────────────── */

type DevProvRow = { id: string; numero: string; proveedor: string; ordenCompra: string | null; motivo: string | null; total: string; items: number; estado: string; notaDebito: string | null; estadoDian: string | null; creadoEn: string };
type DevProvLineaReq = { producto: Producto; cantidad: string };

function DevolucionProveedorView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [devs, setDevs] = useState<DevProvRow[] | null>(null);
  const [proveedores, setProveedores] = useState<Tercero[]>([]);
  const [bodegas, setBodegas] = useState<Bodega[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [provId, setProvId] = useState("");
  const [bodId, setBodId] = useState("");
  const [motivo, setMotivo] = useState("");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Producto[]>([]);
  const [lineas, setLineas] = useState<DevProvLineaReq[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api<DevProvRow[]>("/compras/devoluciones").then(setDevs).catch(() => setDevs([])); }, [api, reload]);
  useEffect(() => { void api<Tercero[]>("/gestion/terceros?rol=proveedor").then((p) => { setProveedores(p); setProvId(p[0]?.id ?? ""); }).catch(() => {}); }, [api]);
  useEffect(() => { void api<Bodega[]>("/inventario/bodegas").then((b) => { setBodegas(b); setBodId(b[0]?.id ?? ""); }).catch(() => {}); }, [api]);
  useEffect(() => {
    if (!q.trim()) { setResults([]); return; }
    const t = setTimeout(() => { void api<Producto[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}&limit=6`).then(setResults).catch(() => {}); }, 250);
    return () => clearTimeout(t);
  }, [q, api]);

  function addLinea(p: Producto) {
    if (lineas.some((l) => l.producto.id === p.id)) { setQ(""); setResults([]); return; }
    setLineas((s) => [...s, { producto: p, cantidad: "1" }]);
    setQ(""); setResults([]);
  }

  async function generar() {
    if (!provId || !bodId) { setMsg({ ok: false, text: "Elige proveedor y bodega." }); return; }
    if (lineas.length === 0 || lineas.some((l) => !(Number(l.cantidad) > 0))) { setMsg({ ok: false, text: "Agrega productos con cantidad mayor a 0." }); return; }
    setBusy(true); setMsg(null);
    try {
      const res = await authFetch("/compras/devoluciones", {
        method: "POST",
        body: JSON.stringify({ proveedorId: provId, bodegaId: bodId, motivo: motivo || undefined, lineas: lineas.map((l) => ({ productoId: l.producto.id, cantidad: Number(l.cantidad) || 0 })) }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      const d = await res.json();
      const nd = d.documentoFiscal ? `${d.documentoFiscal.prefijo}-${d.documentoFiscal.numero}` : "";
      setMsg({ ok: true, text: `Devolución ${d.numero} · nota débito ${nd} (${money(d.total)}). Stock descontado del kardex.` });
      setLineas([]); setMotivo(""); setReload((n) => n + 1);
      setTimeout(() => { setOpen(false); setMsg(null); }, 1200);
    } catch (e) { setMsg({ ok: false, text: `No se pudo: ${(e as Error).message}` }); }
    finally { setBusy(false); }
  }

  return (
    <>
      <PageHead pathname={pathname} actions={
        <button onClick={() => setOpen((v) => !v)} className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover">
          <Icon name={open ? "x" : "plus"} size={14} /> {open ? "Cerrar" : "Nueva devolución"}
        </button>
      } />
      {msg && <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}><Icon name={msg.ok ? "check" : "alert-circle"} size={15} className="mt-0.5 shrink-0" /> {msg.text}</div>}

      {open && (
        <SheetCard onClose={() => setOpen(false)} title="Devolver mercancía a un proveedor" icon="repeat">
          <form onSubmit={(e) => { e.preventDefault(); void generar(); }} className="flex flex-col gap-4 p-2">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL}>Proveedor</label>
                <select className={FIELD} value={provId} onChange={(e) => setProvId(e.target.value)}>
                  {proveedores.length === 0 && <option value="">Sin proveedores</option>}
                  {proveedores.map((p) => <option key={p.id} value={p.id}>{p.nombre}</option>)}
                </select>
              </div>
              <CampoBodega label="Bodega origen" bodegas={bodegas} value={bodId} onChange={setBodId} />
            </div>
            <div className="relative">
              <label className={LABEL}>Agregar producto</label>
              <input className={FIELD} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca por nombre o SKU…" />
              {results.length > 0 && (
                <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-lg border border-border-subtle bg-surface shadow-lg">
                  {results.map((p) => (
                    <li key={p.id}>
                      <button type="button" onClick={() => addLinea(p)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] hover:bg-surface-2">
                        <Icon name="package" size={14} className="text-brand" />
                        <span className="font-medium text-text-primary">{p.nombre}</span>
                        <span className="ml-auto text-[12px] text-text-tertiary">{p.sku}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {lineas.length > 0 && (
              <div className="flex flex-col gap-2">
                {lineas.map((l, i) => (
                  <div key={l.producto.id} className="flex items-center gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
                    <Icon name="package" size={14} className="text-brand" />
                    <span className="flex-1 truncate text-[14px] font-medium text-text-primary">{l.producto.nombre}</span>
                    <span className="text-[12px] text-text-tertiary">Devolver (UDM base)</span>
                    <input type="number" min="0" step="any" value={l.cantidad} onChange={(e) => setLineas((s) => s.map((x, j) => j === i ? { ...x, cantidad: e.target.value } : x))} className="w-24 rounded-lg border border-border-default bg-surface px-2 py-1.5 text-right text-[14px] outline-none focus:border-border-focus" />
                    <button type="button" onClick={() => setLineas((s) => s.filter((_, j) => j !== i))} className="text-text-tertiary hover:text-error-text"><Icon name="x" size={15} /></button>
                  </div>
                ))}
              </div>
            )}
            <div>
              <label className={LABEL}>Motivo</label>
              <input className={FIELD} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Producto averiado, no conforme, vencido…" />
            </div>
            <button type="submit" disabled={busy} className="flex items-center justify-center gap-2 self-start rounded-lg bg-brand px-4 py-2.5 text-[14px] font-bold text-white hover:bg-brand-hover disabled:opacity-50">
              {busy ? <Icon name="loader" size={15} className="animate-spin" /> : <Icon name="repeat" size={15} />} Generar nota débito
            </button>
            <p className="text-[12px] text-text-tertiary">Descuenta el stock del kardex (con costo promedio) y emite la nota débito electrónica al proveedor.</p>
          </form>
        </SheetCard>
      )}

      <Card title="Devoluciones a proveedor emitidas" icon="file-text">
        {!devs ? <Loading /> : devs.length === 0 ? <Empty text="Aún no hay devoluciones a proveedor." /> : (
          <Table
            cols={[{ key: "num", label: "N°" }, { key: "nd", label: "Nota débito" }, { key: "prov", label: "Proveedor" }, { key: "items", label: "Ítems", align: "right" }, { key: "total", label: "Total", align: "right" }, { key: "motivo", label: "Motivo" }, { key: "fecha", label: "Fecha" }, { key: "dian", label: "DIAN", badge: true }]}
            rows={devs.map((d) => ({
              num: <span className="font-semibold text-text-primary">{d.numero}</span>,
              nd: d.notaDebito ?? "—",
              prov: d.proveedor,
              items: num(d.items),
              total: money(d.total),
              motivo: d.motivo ?? "—",
              fecha: new Date(d.creadoEn).toLocaleDateString("es-CO"),
              dian: d.estadoDian ? d.estadoDian.replace(/_/g, " ") : "—",
            }))}
          />
        )}
      </Card>
    </>
  );
}

/* ─────────────────────── Administración › Retenciones ───────────────────────
 * Catálogo de conceptos que el CLIENTE nos practica al pagarnos, y el UVT de
 * cada año. Nada de esto se inventa desde el código: las tarifas y las bases
 * mínimas las pone el contador, y mientras no se active un concepto el sistema
 * factura como siempre (retención en cero).
 */

interface ConceptoRetencion {
  id: string;
  tipo: "RETEFUENTE" | "RETEIVA" | "RETEICA";
  nombre: string;
  codigoDian: string | null;
  tarifaPorcentaje: number;
  baseUvt: number;
  cuentaPuc: string | null;
  activo: boolean;
  facturas: number;
}

interface RetencionesConfig {
  conceptos: ConceptoRetencion[];
  uvt: Array<{ anio: number; valor: number }>;
  avisos: string[];
}

/** Sobre qué se calcula cada tipo. Se enseña porque es la duda de siempre. */
const BASE_DE: Record<ConceptoRetencion["tipo"], string> = {
  RETEFUENTE: "subtotal (sin IVA)",
  RETEIVA: "IVA facturado",
  RETEICA: "subtotal (sin IVA)",
};

function RetencionesView({ pathname }: { pathname: string }) {
  const api = useApi();
  const { authFetch } = useAuth();
  const [data, setData] = useState<RetencionesConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editando, setEditando] = useState<ConceptoRetencion | null>(null);
  const [creando, setCreando] = useState(false);
  const anioActual = new Date().getFullYear();
  const [uvtAnio, setUvtAnio] = useState(String(anioActual));
  const [uvtValor, setUvtValor] = useState("");

  const cargar = useCallback(() => {
    setError(null);
    api<RetencionesConfig>("/configuracion/retenciones")
      .then(setData)
      .catch((e) => setError(mensajeDeError(e, "No se pudo cargar la configuración de retenciones")));
  }, [api]);

  useEffect(() => { cargar(); }, [cargar]);

  async function guardarUvt() {
    setMsg(null);
    try {
      const res = await authFetch("/configuracion/retenciones/uvt", {
        method: "PUT",
        body: JSON.stringify({ anio: Number(uvtAnio), valor: Number(uvtValor) }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setUvtValor("");
      setMsg({ ok: true, text: `UVT de ${uvtAnio} guardado.` });
      cargar();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  async function eliminar(c: ConceptoRetencion) {
    setMsg(null);
    try {
      const res = await authFetch(`/configuracion/retenciones/conceptos/${c.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({ ok: true, text: `Se eliminó "${c.nombre}".` });
      cargar();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  async function alternar(c: ConceptoRetencion) {
    setMsg(null);
    try {
      const res = await authFetch(`/configuracion/retenciones/conceptos/${c.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          tipo: c.tipo,
          nombre: c.nombre,
          codigoDian: c.codigoDian ?? undefined,
          tarifaPorcentaje: c.tarifaPorcentaje,
          baseUvt: c.baseUvt,
          cuentaPuc: c.cuentaPuc ?? undefined,
          activo: !c.activo,
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      setMsg({
        ok: true,
        text: c.activo
          ? `"${c.nombre}" queda inactivo: deja de retenerse en las próximas ventas.`
          : `"${c.nombre}" activo: se aplicará a los clientes marcados como agentes de retención.`,
      });
      cargar();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  if (error) return (<><PageHead pathname={pathname} /><ErrorBox msg={error} /></>);
  if (!data) return (<><PageHead pathname={pathname} /><Loading /></>);

  const activos = data.conceptos.filter((c) => c.activo).length;
  const uvtDelAnio = data.uvt.find((u) => u.anio === anioActual);

  return (
    <>
      <PageHead pathname={pathname} />

      <div className="flex items-start gap-2 rounded-lg bg-surface-2 px-3 py-2 text-[13px] text-text-secondary">
        <Icon name="info" size={15} className="mt-0.5 shrink-0" />
        <span>
          Estas retenciones las practica <strong>el cliente</strong> cuando nos paga. Solo se aplican
          a los terceros marcados como <strong>agente de retención</strong> en su ficha, y bajan lo
          que el cliente debe: la factura, el IVA y el total NO cambian.
        </span>
      </div>

      {data.avisos.map((a) => (
        <div key={a} className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-warning-text">
          <Icon name="alert-triangle" size={15} className="mt-0.5 shrink-0" />
          <span>{a}</span>
        </div>
      ))}

      {msg && (
        <div className={`rounded-lg px-3 py-2 text-[13px] ${msg.ok ? "bg-success-soft text-success-text" : "bg-error-soft text-error-text"}`}>
          {msg.text}
        </div>
      )}

      <Card
        title="Conceptos de retención"
        icon="percent"
        right={
          <div className="flex items-center gap-2">
            <span className="text-[12px] text-text-tertiary">
              {num(activos)} activo{activos === 1 ? "" : "s"}
            </span>
            <button
              onClick={() => { setCreando(true); setEditando(null); }}
              className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-brand-hover"
            >
              <Icon name="plus" size={14} /> Nuevo concepto
            </button>
          </div>
        }
      >
        {data.conceptos.length === 0 ? (
          <div className="px-3 py-6 text-center text-[13px] text-text-tertiary">
            Todavía no hay conceptos. Mientras esta lista esté vacía todas las facturas salen con
            retención en cero, que es como venía funcionando el sistema.
          </div>
        ) : (
          <Table
            cols={[
              { key: "nombre", label: "Concepto" },
              { key: "tipo", label: "Tipo" },
              { key: "base", label: "Se calcula sobre" },
              { key: "tarifa", label: "Tarifa", align: "right" },
              { key: "minimo", label: "Base mínima", align: "right" },
              { key: "estado", label: "Estado", badge: true },
              { key: "acciones", label: "" },
            ]}
            rows={data.conceptos.map((c) => ({
              nombre: (
                <div>
                  <div className="font-medium text-text-primary">{c.nombre}</div>
                  {c.codigoDian && <div className="text-[12px] text-text-tertiary">Código DIAN {c.codigoDian}</div>}
                </div>
              ),
              tipo: c.tipo,
              base: BASE_DE[c.tipo],
              tarifa: `${c.tarifaPorcentaje} %`,
              minimo: c.baseUvt > 0 ? `${num(c.baseUvt)} UVT` : "sin mínimo",
              estado: c.activo ? "Activo" : "Inactivo",
              acciones: (
                <div className="flex justify-end gap-1.5">
                  <button
                    onClick={() => { setEditando(c); setCreando(false); }}
                    className="rounded-lg border border-border px-2 py-1 text-[12px] hover:bg-surface-2"
                  >
                    Editar
                  </button>
                  <BotonAccion
                    onClick={() => alternar(c)}
                    className="rounded-lg border border-border px-2 py-1 text-[12px] hover:bg-surface-2"
                  >
                    {c.activo ? "Desactivar" : "Activar"}
                  </BotonAccion>
                  {c.facturas === 0 && (
                    <BotonAccion
                      onClick={() => eliminar(c)}
                      textoCargando="Eliminando…"
                      className="rounded-lg border border-border px-2 py-1 text-[12px] text-error hover:bg-error-soft"
                    >
                      Eliminar
                    </BotonAccion>
                  )}
                </div>
              ),
            }))}
          />
        )}
      </Card>

      {(creando || editando) && (
        <FormularioConcepto
          concepto={editando}
          onCerrar={() => { setCreando(false); setEditando(null); }}
          onGuardado={(texto) => {
            setCreando(false);
            setEditando(null);
            setMsg({ ok: true, text: texto });
            cargar();
          }}
        />
      )}

      <Card title="UVT por año" icon="calendar">
        <div className="flex flex-col gap-3 p-2">
          <p className="text-[13px] text-text-secondary">
            La base mínima de un concepto se expresa en UVT, así que sin el UVT del año ese concepto
            <strong> no retiene</strong> (y sale avisado arriba). El valor lo publica la DIAN cada
            diciembre para el año siguiente.
          </p>
          {!uvtDelAnio && (
            <div className="rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-warning-text">
              No está cargado el UVT de {anioActual}.
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className={LABEL}>Año</label>
              <input className={`${FIELD} w-28`} inputMode="numeric" value={uvtAnio} onChange={(e) => setUvtAnio(e.target.value)} />
            </div>
            <div>
              <label className={LABEL}>Valor del UVT</label>
              <input className={`${FIELD} w-40`} inputMode="decimal" value={uvtValor} onChange={(e) => setUvtValor(e.target.value)} placeholder="49799" />
            </div>
            <BotonAccion
              onClick={guardarUvt}
              icono="save"
              textoCargando="Guardando…"
              disabled={!uvtValor.trim()}
              className="rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              Guardar UVT
            </BotonAccion>
          </div>
          {data.uvt.length > 0 && (
            <Table
              cols={[
                { key: "anio", label: "Año" },
                { key: "valor", label: "Valor", align: "right" },
              ]}
              rows={data.uvt.map((u) => ({ anio: String(u.anio), valor: money(u.valor) }))}
            />
          )}
        </div>
      </Card>
    </>
  );
}

/**
 * Alta y edición de un concepto. La tarifa se pide en PORCENTAJE y no en
 * fracción: pedir 0,025 en pantalla es la forma más fácil de que alguien
 * escriba 2.5 y el sistema retenga el 250 %.
 */
function FormularioConcepto({
  concepto,
  onCerrar,
  onGuardado,
}: {
  concepto: ConceptoRetencion | null;
  onCerrar: () => void;
  onGuardado: (texto: string) => void;
}) {
  const { authFetch } = useAuth();
  const [tipo, setTipo] = useState<ConceptoRetencion["tipo"]>(concepto?.tipo ?? "RETEFUENTE");
  const [nombre, setNombre] = useState(concepto?.nombre ?? "");
  const [codigoDian, setCodigoDian] = useState(concepto?.codigoDian ?? "");
  const [tarifa, setTarifa] = useState(concepto ? String(concepto.tarifaPorcentaje) : "");
  const [baseUvt, setBaseUvt] = useState(concepto ? String(concepto.baseUvt) : "0");
  const [cuentaPuc, setCuentaPuc] = useState(concepto?.cuentaPuc ?? "");
  const [error, setError] = useState<string | null>(null);

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const pct = Number(tarifa);
    if (!nombre.trim()) {
      setError("Ponle un nombre al concepto: es lo que se lee en el certificado de retención.");
      return;
    }
    if (!(pct > 0)) {
      setError("La tarifa va en porcentaje y tiene que ser mayor que cero (2.5 = 2,5 %).");
      return;
    }
    try {
      const url = concepto
        ? `/configuracion/retenciones/conceptos/${concepto.id}`
        : "/configuracion/retenciones/conceptos";
      const res = await authFetch(url, {
        method: concepto ? "PATCH" : "POST",
        body: JSON.stringify({
          tipo,
          nombre: nombre.trim(),
          codigoDian: codigoDian.trim() || undefined,
          tarifaPorcentaje: pct,
          baseUvt: Number(baseUvt) || 0,
          cuentaPuc: cuentaPuc.trim() || undefined,
          // Un concepto nuevo nace APAGADO: activarlo es una decisión aparte y
          // cambia lo que se le cobra al cliente en la siguiente venta.
          activo: concepto?.activo ?? false,
        }),
      });
      if (!res.ok) throw new Error(await mensajeError(res));
      onGuardado(
        concepto
          ? `"${nombre.trim()}" actualizado.`
          : `"${nombre.trim()}" creado. Queda inactivo hasta que lo actives.`,
      );
    } catch (e2) {
      setError((e2 as Error).message);
    }
  }

  return (
    <Card title={concepto ? "Editar concepto" : "Nuevo concepto"} icon="percent">
      <form onSubmit={guardar} className="grid grid-cols-1 gap-4 p-2 sm:grid-cols-2">
        <div>
          <label className={LABEL}>Tipo</label>
          <select className={FIELD} value={tipo} onChange={(e) => setTipo(e.target.value as ConceptoRetencion["tipo"])}>
            <option value="RETEFUENTE">RETEFUENTE (renta)</option>
            <option value="RETEIVA">RETEIVA</option>
            <option value="RETEICA">RETEICA</option>
          </select>
          <p className="mt-1 text-[12px] text-text-tertiary">Se calcula sobre el {BASE_DE[tipo]}.</p>
        </div>
        <div>
          <label className={LABEL}>Nombre</label>
          <input className={FIELD} value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="Compras generales (declarante)" />
        </div>
        <div>
          <label className={LABEL}>Tarifa (%)</label>
          <input className={FIELD} inputMode="decimal" value={tarifa} onChange={(e) => setTarifa(e.target.value)} placeholder="2.5" />
          <p className="mt-1 text-[12px] text-text-tertiary">En porcentaje: escribe 2.5 para el 2,5 %.</p>
        </div>
        <div>
          <label className={LABEL}>Base mínima (UVT)</label>
          <input className={FIELD} inputMode="decimal" value={baseUvt} onChange={(e) => setBaseUvt(e.target.value)} placeholder="27" />
          <p className="mt-1 text-[12px] text-text-tertiary">0 = se retiene desde el primer peso.</p>
        </div>
        <div>
          <label className={LABEL}>Código DIAN</label>
          <input className={FIELD} value={codigoDian} onChange={(e) => setCodigoDian(e.target.value)} placeholder="365" />
        </div>
        <div>
          <label className={LABEL}>Cuenta PUC</label>
          <input className={FIELD} value={cuentaPuc} onChange={(e) => setCuentaPuc(e.target.value)} placeholder="236540" />
        </div>
        {error && (
          <div className="rounded-lg bg-error-soft px-3 py-2 text-[13px] text-error-text sm:col-span-2">{error}</div>
        )}
        <div className="flex gap-2 sm:col-span-2">
          <BotonAccion type="submit" icono="save" textoCargando="Guardando…" className="rounded-lg bg-brand px-3 py-2 text-[13px] font-semibold text-white hover:bg-brand-hover">
            Guardar
          </BotonAccion>
          <button type="button" onClick={onCerrar} className="rounded-lg border border-border px-3 py-2 text-[13px] hover:bg-surface-2">
            Cancelar
          </button>
        </div>
      </form>
    </Card>
  );
}

export function ModuleRouter({ pathname }: { pathname: string }) {
  const href = activeNavHref(pathname);
  switch (href) {
    case "/inventario": return <InventarioResumen pathname={pathname} />;
    case "/inventario/productos": return <ProductosView pathname={pathname} />;
    case "/inventario/existencias": return <ExistenciasView pathname={pathname} />;
    case "/inventario/bodegas": return <BodegasView pathname={pathname} />;
    case "/inventario/ajustes": return <AjustesView pathname={pathname} />;
    case "/inventario/alertas": return <AlertasView pathname={pathname} />;
    case "/inventario/traslados": return <TrasladosView pathname={pathname} />;
    case "/inventario/lotes": return <LotesView pathname={pathname} />;
    case "/servicios": return <ServiciosView pathname={pathname} />;
    case "/servicios/rma": return <GarantiasView pathname={pathname} />;
    case "/finanzas/conciliacion": return <ConciliacionView pathname={pathname} />;
    case "/pos": return <POSView pathname={pathname} />;
    // Gestión (datos reales del backend)
    case "/clientes": return <TercerosView pathname={pathname} rol="cliente" />;
    case "/compras/proveedores": return <TercerosView pathname={pathname} rol="proveedor" />;
    case "/clientes/cartera": return <CarteraView pathname={pathname} />;
    case "/clientes/recibos": return <RecibosView pathname={pathname} />;
    case "/clientes/precios": return <ListasPrecioView pathname={pathname} />;
    case "/empleados": return <EmpleadosView pathname={pathname} />;
    case "/compras/ordenes": return <ComprasView pathname={pathname} />;
    case "/compras/recepciones": return <ComprasView pathname={pathname} />;
    case "/compras/cxp": return <CxpView pathname={pathname} />;
    case "/compras/devoluciones": return <DevolucionProveedorView pathname={pathname} />;
    case "/ventas/facturas": return <FacturasVentaView pathname={pathname} />;
    case "/ventas/cotizaciones": return <CotizacionesView pathname={pathname} />;
    case "/ventas/devoluciones": return <DevolucionesView pathname={pathname} />;
    case "/ventas/pedidos": return <PedidosView pathname={pathname} />;
    case "/ventas/promociones": return <PromocionesView pathname={pathname} />;
    case "/inventario/toma-fisica": return <TomaFisicaView pathname={pathname} />;
    case "/inventario/mermas": return <MermasView pathname={pathname} />;
    case "/facturacion": return <DocumentosDianView pathname={pathname} />;
    case "/facturacion/resoluciones": return <ResolucionesView pathname={pathname} />;
    case "/facturacion/contingencia": return <ContingenciaView pathname={pathname} />;
    case "/cajas": return <AperturaCajaView pathname={pathname} />;
    case "/cajas/sangrias": return <SangriasView pathname={pathname} />;
    case "/cajas/arqueo": return <ArqueoView pathname={pathname} />;
    case "/configuracion": return <ConfiguracionEmpresaView pathname={pathname} />;
    case "/configuracion/usuarios": return <UsuariosView pathname={pathname} />;
    case "/configuracion/cajas": return <AdminCajasView pathname={pathname} />;
    case "/configuracion/auditoria": return <AuditoriaView pathname={pathname} />;
    case "/configuracion/salud": return <SaludView pathname={pathname} />;
    case "/configuracion/retenciones": return <RetencionesView pathname={pathname} />;
    case "/configuracion/whatsapp": return <WhatsappView pathname={pathname} />;
    case "/configuracion/seguridad": return <SeguridadView pathname={pathname} />;
    case "/reportes": return <ReportesVentasView pathname={pathname} />;
    case "/reportes/margen": return <ReportesMargenView pathname={pathname} />;
    case "/reportes/top": return <ReportesTopView pathname={pathname} />;
    case "/reportes/cartera": return <ReportesCarteraView pathname={pathname} />;
    default: return <SampleDataView pathname={pathname} />;
  }
}
