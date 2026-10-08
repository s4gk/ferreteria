"use client";

import { Icon } from "@/components/Icon";

/*
  Tarjeta de indicador: cifra grande, variación contra el período anterior y una
  minigráfica de tendencia.

  La minigráfica va en SVG a mano, NO con la librería de gráficos: estas tarjetas
  están siempre visibles en el tablero, y tirar de Recharts aquí obligaría a
  descargar sus 106 KB antes de pintar la primera cifra. Una polilínea no
  justifica esa factura.
*/

type Tono = "brand" | "success" | "warning" | "neutral";

const TONO: Record<Tono, { fondo: string; trazo: string }> = {
  brand: { fondo: "bg-brand-soft text-brand", trazo: "var(--color-chart-1)" },
  success: { fondo: "bg-success-soft text-success-text", trazo: "var(--color-success)" },
  warning: { fondo: "bg-warning-soft text-warning-text", trazo: "var(--color-warning)" },
  neutral: { fondo: "bg-surface-2 text-text-secondary", trazo: "var(--color-chart-axis)" },
};

/** Polilínea normalizada a la caja. Sin ejes ni escala: es una forma, no un gráfico. */
function Sparkline({ datos, trazo }: { datos: number[]; trazo: string }) {
  if (datos.length < 2) return null;
  const W = 96, H = 28, P = 2;
  const min = Math.min(...datos);
  const max = Math.max(...datos);
  const span = max - min || 1;
  const x = (i: number) => P + (i * (W - P * 2)) / (datos.length - 1);
  const y = (v: number) => H - P - ((v - min) / span) * (H - P * 2);
  const linea = datos.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${linea} L${x(datos.length - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z`;

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden className="shrink-0 overflow-visible">
      <path d={area} fill={trazo} opacity={0.12} />
      <path d={linea} fill="none" stroke={trazo} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(datos.length - 1)} cy={y(datos[datos.length - 1]!)} r={2.5} fill={trazo} />
    </svg>
  );
}

export function StatTile({
  icon, label, value, delta, serie, tono = "brand", pie, destacada = false, subirEsBueno = true, className = "",
}: {
  icon: string;
  label: string;
  value: string;
  /** Variación en % contra el período anterior. */
  delta?: number | null;
  serie?: number[];
  tono?: Tono;
  /** Línea de apoyo bajo la cifra (contexto, no adorno). */
  pie?: string;
  /** La cifra que encabeza la vista: va en color lleno. Solo una por franja. */
  destacada?: boolean;
  /**
   * `false` invierte el COLOR de la variación sin invertir la flecha: la cartera
   * vencida que sube lleva flecha arriba —porque subió— y se pinta en rojo
   * —porque eso es malo—. Pintar de verde todo lo que crece es el error clásico
   * de un panel financiero: enseña la morosidad disparada con la misma cara de
   * satisfacción que un récord de ventas.
   */
  subirEsBueno?: boolean;
  className?: string;
}) {
  const t = TONO[tono];
  // Una variación de 0 % no es "sin cambio" si no había con qué comparar: en ese
  // caso `delta` llega null y no se pinta nada, en vez de un +0 % engañoso.
  const hayDelta = delta != null && Number.isFinite(delta);
  const sube = hayDelta && delta! >= 0;
  const bueno = sube === subirEsBueno;

  return (
    <div
      className={`flex flex-col rounded-xl border p-4 ${className} ${
        destacada ? "border-brand bg-brand text-white" : "border-border-subtle bg-surface"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
            destacada ? "bg-white/20 text-white" : t.fondo
          }`}
        >
          <Icon name={icon} size={17} />
        </span>
        {serie && serie.length > 1 && (
          <Sparkline datos={serie} trazo={destacada ? "#ffffff" : t.trazo} />
        )}
      </div>

      <p
        className={`mt-3 font-bold tracking-tight tabular-nums ${
          destacada ? "text-[26px] text-white" : "text-[22px] text-text-primary"
        }`}
      >
        {value}
      </p>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <p className={`text-[12px] ${destacada ? "text-white/80" : "text-text-tertiary"}`}>{label}</p>
        {hayDelta && (
          <span
            className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums ${
              destacada
                ? "bg-white/20 text-white"
                : bueno
                  ? "bg-success-soft text-success-text"
                  : "bg-error-soft text-error-text"
            }`}
          >
            {/* La flecha dice si SUBIÓ; el color, si eso es bueno. */}
            <Icon name={sube ? "trending-up" : "trending-down"} size={12} />
            {/*
              Por encima de ×10 el porcentaje deja de leerse: «+1212 %» no dice
              nada que «×13,1» no diga mejor, y además da la sensación de que la
              cifra está mal calculada.
            */}
            {Math.abs(delta!) >= 900
              ? `×${(1 + delta! / 100).toLocaleString("es-CO", { maximumFractionDigits: 1 })}`
              : `${sube ? "+" : ""}${delta!.toFixed(0)}%`}
          </span>
        )}
      </div>
      {pie && (
        <p className={`mt-1 text-[11px] ${destacada ? "text-white/70" : "text-text-tertiary"}`}>{pie}</p>
      )}
    </div>
  );
}

/**
 * Los indicadores de segundo orden, en UNA caja con renglones.
 *
 * No son cinco tarjetas sueltas porque cinco no llenan doce carriles: quedarían
 * una o dos huérfanas y la rejilla acabaría en escalón. Juntos ocupan un hueco
 * del mosaico y de paso dicen lo que son — cifras que se repasan, no que se
 * miran de frente.
 */
export function FichaDeRenglones({
  titulo, filas, className = "",
}: {
  titulo: string;
  filas: Array<{ label: string; value: string; tono?: Tono }>;
  className?: string;
}) {
  return (
    <div className={`flex flex-col rounded-xl border border-border-subtle bg-surface p-4 ${className}`}>
      <p className="mb-1 text-[12px] font-semibold text-text-secondary">{titulo}</p>
      <div className="flex flex-1 flex-col divide-y divide-border-subtle">
        {filas.map((f) => (
          <div key={f.label} className="flex flex-1 items-center justify-between gap-3 py-1.5">
            <span className="text-[12px] text-text-tertiary">{f.label}</span>
            <span className="text-[14px] font-bold tabular-nums text-text-primary">{f.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
