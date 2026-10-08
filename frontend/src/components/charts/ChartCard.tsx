"use client";

import { Icon } from "@/components/Icon";

/** Marco común: título, subtítulo y el sitio del gráfico. */
export function ChartCard({
  title, subtitle, right, children, vacio, className = "",
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  /** Mensaje cuando no hay datos: un gráfico vacío parece un fallo. */
  vacio?: string;
  /** Carriles que ocupa en el mosaico; los reparte quien monta la fila. */
  className?: string;
}) {
  return (
    <div className={`flex flex-col rounded-xl border border-border-subtle bg-surface p-4 ${className}`}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[14px] font-bold text-text-primary">{title}</h3>
          {subtitle && <p className="text-[12px] text-text-tertiary">{subtitle}</p>}
        </div>
        {right}
      </div>
      {vacio ? (
        <div className="flex h-[200px] flex-col items-center justify-center gap-2 text-text-tertiary">
          <Icon name="bar-chart-3" size={22} className="opacity-40" />
          <p className="text-[12px]">{vacio}</p>
        </div>
      ) : (
        children
      )}
    </div>
  );
}
