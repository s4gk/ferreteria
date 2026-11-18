"use client";

import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  ComposedChart,
  ReferenceLine,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
export { ChartCard } from "./ChartCard";

/*
  Gráficos del tablero.

  Los colores NO se escriben aquí: salen de los tokens `--color-chart-*` de
  globals.css, que están validados (banda de luminosidad, croma, separación para
  daltonismo y contraste contra la superficie real, en claro y en oscuro). Poner
  un hex suelto en este archivo se saltaría esa comprobación.

  Recharts no entiende `var(--x)` en todos sus props —algunos acaban en atributos
  SVG que sí lo aceptan, pero otros los usa para calcular—, así que los tokens se
  leen del DOM una vez y se pasan como hex.
*/

/** Tokens de gráfico resueltos a hex, recalculados al cambiar de tema. */
function useChartTokens() {
  const leer = () => {
    if (typeof window === "undefined") return null;
    const cs = getComputedStyle(document.documentElement);
    const v = (n: string) => cs.getPropertyValue(n).trim();
    return {
      serie: [v("--color-chart-1"), v("--color-chart-2"), v("--color-chart-3"), v("--color-chart-4")],
      seq: [
        v("--color-chart-seq-1"), v("--color-chart-seq-2"), v("--color-chart-seq-3"),
        v("--color-chart-seq-4"), v("--color-chart-seq-5"),
      ],
      muted: v("--color-chart-muted"),
      grid: v("--color-chart-grid"),
      axis: v("--color-chart-axis"),
      surface: v("--color-surface"),
      texto: v("--color-text-secondary"),
    };
  };

  const [tok, setTok] = useState<ReturnType<typeof leer>>(null);

  useEffect(() => {
    setTok(leer());
    // El tema se cambia poniendo `data-theme` en <html>; sin esto los gráficos
    // se quedarían con los colores del modo anterior hasta recargar.
    const obs = new MutationObserver(() => setTok(leer()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const alCambiar = () => setTok(leer());
    mq.addEventListener("change", alCambiar);
    return () => { obs.disconnect(); mq.removeEventListener("change", alCambiar); };
  }, []);

  return tok;
}

const COP = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const NUM = new Intl.NumberFormat("es-CO");
/** Cifra corta para los ejes: "1,2 M" cabe donde "$1.234.567" no. */
function corto(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) return `${(n / 1_000_000).toLocaleString("es-CO", { maximumFractionDigits: 1 })} M`;
  if (a >= 1_000) return `${Math.round(n / 1_000)} k`;
  return NUM.format(n);
}

/** Recuadro del tooltip. Comparte tipografía con el resto de la app. */
function Caja({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border-default bg-surface px-3 py-2 text-[13px] shadow-lg">
      {children}
    </div>
  );
}

type PuntoVenta = { dia: string; total: number; tickets: number; anterior?: number };

/**
 * Ventas por día contra el mismo tramo del período anterior.
 *
 * Es el patrón de ÉNFASIS, no dos categorías: lo de ahora va en color y lo
 * anterior en gris de contexto. Por eso el gris no sale del juego categórico
 * —no es «la serie 2»— sino del token apagado.
 *
 * Los tickets NO van como segundo eje: dos escalas en un mismo gráfico es el
 * error de manual. Viven en el tooltip y en las tarjetas de arriba.
 */
export function VentasPorDia({ datos, promedio, alto = 240 }: { datos: PuntoVenta[]; promedio?: number; alto?: number }) {
  const tok = useChartTokens();
  if (!tok) return <div style={{ height: alto }} className="animate-pulse rounded-lg bg-surface-2" />;

  const hayComparacion = datos.some((d) => d.anterior != null);

  return (
    <div className="flex flex-col gap-2">
      {/* Con dos series la leyenda es obligatoria: la identidad no puede
          depender solo del color. */}
      {hayComparacion && (
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
          <li className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded-full" style={{ background: tok.serie[0] }} />
            <span className="font-medium text-text-secondary">Este período</span>
          </li>
          <li className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded-full" style={{ background: tok.muted }} />
            <span className="font-medium text-text-tertiary">Período anterior</span>
          </li>
          {promedio != null && (
            <li className="flex items-center gap-1.5">
              <span className="h-0 w-4 border-t border-dashed" style={{ borderColor: tok.axis }} />
              <span className="font-medium text-text-tertiary">Promedio {corto(promedio)}</span>
            </li>
          )}
        </ul>
      )}

      <ResponsiveContainer width="100%" height={alto}>
        {/* Margen derecho amplio: con 8 px el último día quedaba cortado contra el borde. */}
        <ComposedChart data={datos} margin={{ top: 8, right: 24, bottom: 0, left: 8 }}>
          <defs>
            <linearGradient id="gradVentas" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={tok.serie[0]} stopOpacity={0.22} />
              <stop offset="100%" stopColor={tok.serie[0]} stopOpacity={0.01} />
            </linearGradient>
          </defs>
          {/* Rejilla recesiva: solo horizontal, que es la que ayuda a leer valores. */}
          <CartesianGrid stroke={tok.grid} vertical={false} />
          <XAxis
            dataKey="dia" tickLine={false} axisLine={false}
            tick={{ fill: tok.axis, fontSize: 11 }} minTickGap={16}
          />
          <YAxis
            tickLine={false} axisLine={false} width={52}
            tick={{ fill: tok.axis, fontSize: 11 }} tickFormatter={corto}
          />
          <Tooltip
            cursor={{ stroke: tok.axis, strokeDasharray: "3 3" }}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0]!.payload as PuntoVenta;
              const dif = p.anterior ? ((p.total - p.anterior) / p.anterior) * 100 : null;
              return (
                <Caja>
                  <p className="font-semibold text-text-primary">{label}</p>
                  <p className="text-text-secondary">{COP.format(p.total)}</p>
                  <p className="text-text-tertiary">
                    {NUM.format(p.tickets)} {p.tickets === 1 ? "ticket" : "tickets"}
                  </p>
                  {p.anterior != null && (
                    <p className="mt-1 border-t border-border-subtle pt-1 text-text-tertiary">
                      Anterior {COP.format(p.anterior)}
                      {dif != null && ` · ${dif >= 0 ? "+" : ""}${dif.toFixed(0)}%`}
                    </p>
                  )}
                </Caja>
              );
            }}
          />
          {promedio != null && (
            <ReferenceLine y={promedio} stroke={tok.axis} strokeDasharray="4 4" strokeWidth={1} />
          )}
          {hayComparacion && (
            <Line
              type="monotone" dataKey="anterior" stroke={tok.muted} strokeWidth={1.5}
              strokeDasharray="4 3" dot={false} activeDot={false}
            />
          )}
          <Area
            type="monotone" dataKey="total" stroke={tok.serie[0]} strokeWidth={2}
            fill="url(#gradVentas)" dot={false}
            activeDot={{ r: 4, strokeWidth: 2, stroke: tok.surface }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

type Porcion = { nombre: string; valor: number };

/**
 * Reparto por método de pago: barra apilada horizontal (parte-de-un-todo).
 *
 * Lleva leyenda Y etiqueta directa del porcentaje. No es adorno: en modo claro
 * dos de los cuatro tonos quedan por debajo de 3:1 contra el blanco, y el
 * verificador obliga a que la identidad no dependa solo del color.
 */
export function RepartoPagos({ datos }: { datos: Porcion[] }) {
  const tok = useChartTokens();
  if (!tok) return <div className="h-[110px] animate-pulse rounded-lg bg-surface-2" />;

  const total = datos.reduce((a, d) => a + d.valor, 0) || 1;
  // Una sola fila con una columna por método: así se apilan en horizontal.
  const fila: Record<string, number> = {};
  for (const d of datos) fila[d.nombre] = d.valor;

  return (
    <div className="flex flex-col gap-3">
      <ResponsiveContainer width="100%" height={56}>
        <BarChart data={[fila]} layout="vertical" margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
          <XAxis type="number" hide domain={[0, total]} />
          <YAxis type="category" hide />
          <Tooltip
            cursor={false}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              return (
                <Caja>
                  {payload.map((p) => (
                    <p key={String(p.dataKey)} className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
                      <span className="font-semibold text-text-primary">{String(p.dataKey)}</span>
                      <span className="text-text-secondary">{COP.format(Number(p.value))}</span>
                    </p>
                  ))}
                </Caja>
              );
            }}
          />
          {datos.map((d, i) => (
            <Bar
              key={d.nombre} dataKey={d.nombre} stackId="pagos"
              fill={tok.serie[i % tok.serie.length]}
              // 2px de superficie entre segmentos: sin el hueco, dos tonos
              // contiguos se leen como uno solo.
              stroke={tok.surface} strokeWidth={2}
              radius={i === 0 ? [4, 0, 0, 4] : i === datos.length - 1 ? [0, 4, 4, 0] : 0}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>

      <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
        {datos.map((d, i) => (
          <li key={d.nombre} className="flex items-center gap-1.5 text-[13px]">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-[3px]"
              style={{ background: tok.serie[i % tok.serie.length] }}
            />
            <span className="font-medium text-text-secondary">{d.nombre}</span>
            <span className="font-semibold text-text-primary">
              {Math.round((d.valor / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type BarraH = { nombre: string; valor: number };

/**
 * Comparar magnitudes: barras horizontales con rampa de UNA tinta (más = más
 * oscuro). Horizontal porque los nombres de producto son largos y en vertical
 * habría que girarlos.
 */
export function BarrasHorizontales({ datos, alto = 240 }: { datos: BarraH[]; alto?: number }) {
  const tok = useChartTokens();
  if (!tok) return <div style={{ height: alto }} className="animate-pulse rounded-lg bg-surface-2" />;

  const max = Math.max(...datos.map((d) => d.valor), 1);
  const paso = (v: number) => {
    const i = Math.min(tok.seq.length - 1, Math.floor((v / max) * tok.seq.length));
    return tok.seq[i]!;
  };

  return (
    <ResponsiveContainer width="100%" height={alto}>
      <BarChart data={datos} layout="vertical" margin={{ top: 0, right: 56, bottom: 0, left: 8 }}>
        <CartesianGrid stroke={tok.grid} horizontal={false} />
        <XAxis type="number" hide />
        <YAxis
          type="category" dataKey="nombre" width={150} tickLine={false} axisLine={false}
          tick={{ fill: tok.axis, fontSize: 11 }}
        />
        <Tooltip
          cursor={{ fill: tok.grid, fillOpacity: 0.4 }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0]!.payload as BarraH;
            return (
              <Caja>
                <p className="font-semibold text-text-primary">{p.nombre}</p>
                <p className="text-text-secondary">{COP.format(p.valor)}</p>
              </Caja>
            );
          }}
        />
        <Bar dataKey="valor" radius={[0, 4, 4, 0]} maxBarSize={18}>
          {datos.map((d) => <Cell key={d.nombre} fill={paso(d.valor)} />)}
          {/* Etiqueta directa: el valor exacto sin tener que pasar el ratón. */}
          <LabelList
            dataKey="valor" position="right"
            formatter={(v: unknown) => (typeof v === "number" ? corto(v) : "")}
            style={{ fill: tok.texto, fontSize: 11, fontWeight: 600 }}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

type Tramo = { nombre: string; valor: number; cuentas: number; vencido: boolean };

/**
 * Cartera por antigüedad. Es una escala ORDENADA (corriente → 90+), no
 * categorías sueltas, así que va con la rampa de una sola tinta ordenada por
 * POSICIÓN y no por valor: el paso más oscuro es siempre el tramo más viejo,
 * aunque ese mes tenga menos plata.
 *
 * Los tramos ya vencidos se marcan con el color de aviso porque son un estado,
 * no un dato más de la serie — y llevan además la palabra «vencido», que el
 * color solo no basta.
 */
export function CarteraPorTramo({ datos }: { datos: Tramo[] }) {
  const tok = useChartTokens();
  if (!tok) return <div className="h-[200px] animate-pulse rounded-lg bg-surface-2" />;

  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={datos} margin={{ top: 16, right: 8, bottom: 0, left: 8 }}>
        <CartesianGrid stroke={tok.grid} vertical={false} />
        <XAxis dataKey="nombre" tickLine={false} axisLine={false} tick={{ fill: tok.axis, fontSize: 11 }} />
        <YAxis tickLine={false} axisLine={false} width={52} tick={{ fill: tok.axis, fontSize: 11 }} tickFormatter={corto} />
        <Tooltip
          cursor={{ fill: tok.grid, fillOpacity: 0.4 }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const t = payload[0]!.payload as Tramo;
            return (
              <Caja>
                <p className="font-semibold text-text-primary">{t.nombre}</p>
                <p className="text-text-secondary">{COP.format(t.valor)}</p>
                <p className="text-text-tertiary">
                  {NUM.format(t.cuentas)} {t.cuentas === 1 ? "cuenta" : "cuentas"}
                  {t.vencido && " · vencido"}
                </p>
              </Caja>
            );
          }}
        />
        <Bar dataKey="valor" radius={[4, 4, 0, 0]} maxBarSize={56}>
          {datos.map((t, i) => (
            <Cell key={t.nombre} fill={t.vencido ? "var(--color-warning)" : tok.seq[Math.min(i, tok.seq.length - 1)]} />
          ))}
          <LabelList
            dataKey="valor" position="top"
            formatter={(v: unknown) => (typeof v === "number" && v > 0 ? corto(v) : "")}
            style={{ fill: tok.texto, fontSize: 11, fontWeight: 600 }}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
