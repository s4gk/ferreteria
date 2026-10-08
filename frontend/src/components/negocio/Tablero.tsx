"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Icon } from "@/components/Icon";
import { ChartCard } from "@/components/charts/ChartCard";
import { StatTile, FichaDeRenglones } from "@/components/charts/StatTile";
import { useAuth } from "@/context/AuthProvider";
import { mensajeDeError } from "@/lib/errores";

/**
 * El tablero: las cifras, su jerarquía y de dónde salen.
 *
 * NUEVE CIFRAS IGUALES NO SON NUEVE CIFRAS, SON UNA MANCHA
 *
 * La versión anterior pintaba cuatro tarjetas idénticas y tres gráficos en
 * rejillas apiladas. Todo pesaba lo mismo, así que para encontrar la cifra que
 * uno venía a mirar había que leerlas todas. Ahora hay tres niveles: la primera
 * de la vista va en color lleno —es la respuesta a «¿cómo vamos?»—, las otras
 * tres en tarjeta con su tendencia, y las de segundo orden agrupadas en una
 * sola ficha de renglones.
 *
 * UN SOLO MOSAICO DE DOCE CARRILES
 *
 * Todo cuelga de UNA rejilla de doce columnas, no de cinco rejillas apiladas.
 * Con rejillas separadas cada una reparte a su manera y los bordes verticales
 * de una fila no coinciden con los de la siguiente. Con una sola, las
 * divisiones caen siempre en los mismos carriles y las cajas se alinean solas.
 * Los anchos no van escritos a mano: `carriles()` los reparte para que cada
 * fila sume doce exactos, porque las pestañas enseñan distinto número de
 * paneles y a mano la fila se quedaría coja el día que cambie.
 *
 * LAS PESTAÑAS FILTRAN DE VERDAD
 *
 * «Ventas» y «Cartera» no reordenan lo mismo: quitan de pantalla los
 * indicadores y los paneles de la otra pregunta. Unas pestañas que solo
 * cambiaran el color serían un adorno con aspecto de control.
 *
 * LAS INCOHERENCIAS SE ENSEÑAN, NO SE ESCONDEN
 *
 * El fallo típico de un tablero no es un cálculo equivocado: son dos cifras que
 * no cuadran entre sí. Aquí se comprueba que la cartera vencida no supere la
 * total, que los tramos sumen la cartera y que las ventas netas cuadren con
 * bruto menos devoluciones — y si algo no cuadra, sale arriba y en rojo.
 *
 * CADA PANEL SE CAE SOLO
 *
 * Son cuatro peticiones. Si se cae la de márgenes, las cifras y los gráficos
 * siguen en pantalla y un aviso dice qué faltó. Un panel que se queda en blanco
 * entero porque un gráfico falló cambia lo importante por el adorno.
 */

const Esqueleto = ({ alto }: { alto: number }) => (
  <div style={{ height: alto }} className="animate-pulse rounded-xl bg-surface-2" />
);
const VentasPorDia = dynamic(() => import("@/components/charts").then((m) => m.VentasPorDia), {
  ssr: false, loading: () => <Esqueleto alto={240} />,
});
const RepartoPagos = dynamic(() => import("@/components/charts").then((m) => m.RepartoPagos), {
  ssr: false, loading: () => <Esqueleto alto={110} />,
});
const BarrasHorizontales = dynamic(() => import("@/components/charts").then((m) => m.BarrasHorizontales), {
  ssr: false, loading: () => <Esqueleto alto={240} />,
});
const CarteraPorTramo = dynamic(() => import("@/components/charts").then((m) => m.CarteraPorTramo), {
  ssr: false, loading: () => <Esqueleto alto={200} />,
});

const COP = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const NUM = new Intl.NumberFormat("es-CO");
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const diaCorto = (iso: string) =>
  new Date(iso).toLocaleDateString("es-CO", { day: "2-digit", month: "short" }).replace(".", "");

/**
 * Cuántos carriles ocupa cada caja para que N de ellas llenen los doce exactos.
 * Los repartos que no dividen a doce no están: por eso nunca se pide una fila de
 * cinco — lo que sobra se agrupa en una sola caja.
 */
const CARRILES: Record<number, string> = {
  1: "xl:col-span-12",
  2: "xl:col-span-6",
  3: "xl:col-span-4",
  4: "xl:col-span-3",
  6: "xl:col-span-2",
};
const carriles = (n: number) => CARRILES[n] ?? "xl:col-span-3";

/** Una caja del mosaico, a la espera de saber cuánto mide. El ancho depende de
 *  con quién comparta fila, y eso no se sabe hasta tener la lista entera. */
type Caja = (ancho: string) => ReactNode;

type ReporteVentas = {
  totales: { ventas: number; ventasBrutas: number; devoluciones: number; notasCredito: number; tickets: number; ticketPromedio: number };
  serie: Array<{ dia: string; total: number; tickets: number }>;
  metodos: Array<{ metodo: string; monto: number }>;
};
type ReporteMargen = { totales: { ingreso: number; costo: number; margen: number; margenPct: number } };
type ReporteCartera = {
  totales: { total: number; vencido: number; corriente: number };
  porTramo: Array<{ tramo: string; saldo: number; cuentas: number }>;
  deudores: Array<{ terceroId: string; nombre: string; saldo: number; cuentas: number }>;
};
type TopProducto = { nombre: string; ingreso: number };

const METODO = (m: string) =>
  ({ EFECTIVO: "Efectivo", DATAFONO: "Datáfono", TARJETA: "Tarjeta", TRANSFERENCIA: "Transferencia", CREDITO: "Crédito" })[m] ??
  m.charAt(0) + m.slice(1).toLowerCase().replace(/_/g, " ");
const TRAMO = (t: string) =>
  ({ corriente: "Corriente", "1-30": "1–30 d", "31-60": "31–60 d", "61-90": "61–90 d", "90+": "+90 d" })[t] ?? t;

/**
 * Variación % contra el período anterior, o null si no significa nada.
 *
 * No basta con `antes > 0`: si el período anterior vendió $1.000 y este vendió
 * un millón, sale «+99.900 %», que no informa de nada y además hace sospechar
 * del resto del tablero. Pasa de verdad en una instalación recién puesta en
 * marcha, donde «antes» está casi vacío. Se exige que la base sea al menos el
 * 1 % de la cifra actual para que la comparación tenga sentido; si no, no se
 * pinta flecha — como cuando no hay base en absoluto.
 */
const variacion = (ahora: number, antes: number): number | null => {
  if (!(antes > 0) || antes < Math.abs(ahora) / 100) return null;
  return ((ahora - antes) / antes) * 100;
};

type Vista = "resumen" | "ventas" | "cartera";
const DIAS = 14;

export function Tablero({ nombre }: { nombre: string }) {
  const { authFetch } = useAuth();
  const [vista, setVista] = useState<Vista>("resumen");

  const [ventas, setVentas] = useState<ReporteVentas | null>(null);
  const [previo, setPrevio] = useState<ReporteVentas | null>(null);
  const [margen, setMargen] = useState<ReporteMargen | null>(null);
  const [cartera, setCartera] = useState<ReporteCartera | null>(null);
  const [top, setTop] = useState<TopProducto[] | null>(null);
  const [fallos, setFallos] = useState<string[]>([]);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    const hasta = new Date();
    const desde = new Date();
    desde.setDate(desde.getDate() - (DIAS - 1));
    const finPrevio = new Date(desde);
    finPrevio.setDate(finPrevio.getDate() - 1);
    const iniPrevio = new Date(finPrevio);
    iniPrevio.setDate(iniPrevio.getDate() - (DIAS - 1));
    const rango = `desde=${ymd(desde)}&hasta=${ymd(hasta)}`;

    // Cada petición por su cuenta: que se caiga una no puede vaciar el tablero.
    const pedir = async <T,>(ruta: string, quien: string): Promise<T | null> => {
      try {
        const r = await authFetch(ruta);
        if (!r.ok) throw new Error(await r.text());
        return (await r.json()) as T;
      } catch (e) {
        setFallos((f) => [...f, `${quien}: ${mensajeDeError(e, "no respondió")}`]);
        return null;
      }
    };

    void (async () => {
      const [v, p, m, c, t] = await Promise.all([
        pedir<ReporteVentas>(`/reportes/ventas?${rango}`, "Ventas"),
        pedir<ReporteVentas>(`/reportes/ventas?desde=${ymd(iniPrevio)}&hasta=${ymd(finPrevio)}`, "Período anterior"),
        pedir<ReporteMargen>(`/reportes/margen?${rango}&limit=1`, "Margen"),
        pedir<ReporteCartera>("/reportes/cartera", "Cartera"),
        pedir<{ items: TopProducto[] } | TopProducto[]>(`/reportes/top-productos?${rango}&limit=6`, "Top productos"),
      ]);
      setVentas(v); setPrevio(p); setMargen(m); setCartera(c);
      setTop(Array.isArray(t) ? t : (t?.items ?? null));
      setCargando(false);
    })();
  }, [authFetch]);

  /*
    Comprobación de coherencia. No es paranoia: estas cifras salen de consultas
    distintas y basta que una use otro corte para que el tablero se contradiga.
    Se dice en pantalla porque una cifra que no cuadra destruye la confianza en
    todas las demás, y esconderla no la arregla.
  */
  const incoherencias: string[] = [];
  if (cartera) {
    if (cartera.totales.vencido > cartera.totales.total + 1) {
      incoherencias.push("La cartera vencida supera a la total.");
    }
    const suma = cartera.porTramo.reduce((a, t) => a + t.saldo, 0);
    if (Math.abs(suma - cartera.totales.total) > 1) {
      incoherencias.push(
        `Los tramos suman ${COP.format(suma)} y la cartera total dice ${COP.format(cartera.totales.total)}.`,
      );
    }
  }
  if (ventas) {
    const neto = ventas.totales.ventasBrutas - ventas.totales.devoluciones;
    if (Math.abs(neto - ventas.totales.ventas) > 1) {
      incoherencias.push("Las ventas netas no cuadran con brutas menos devoluciones.");
    }
  }

  const serieComparada = (ventas?.serie ?? []).map((d, i) => ({
    dia: diaCorto(d.dia), total: d.total, tickets: d.tickets, anterior: previo?.serie[i]?.total,
  }));
  const promedioDia = ventas?.serie.length
    ? ventas.serie.reduce((a, d) => a + d.total, 0) / ventas.serie.length
    : undefined;

  /* ── Indicadores como DATOS, no como elementos ya construidos ──
     El ancho y cuál va destacada dependen de CUÁNTOS enseñe la pestaña, y eso
     no se sabe al crearlos; con elementos ya montados habría que reabrirlos
     para reinyectarles props. */
  type Ind = React.ComponentProps<typeof StatTile>;
  const indVentas: Ind[] = [
    {
      icon: "dollar-sign", label: `Ventas · ${DIAS} días`, tono: "brand",
      value: COP.format(ventas?.totales.ventas ?? 0),
      delta: ventas && previo ? variacion(ventas.totales.ventas, previo.totales.ventas) : null,
      serie: ventas?.serie.map((d) => d.total),
      pie: `${NUM.format(ventas?.totales.tickets ?? 0)} tickets`,
    },
    {
      icon: "trending-up", label: "Margen bruto", tono: "success",
      value: `${(margen?.totales.margenPct ?? 0).toFixed(1)} %`,
      pie: margen ? COP.format(margen.totales.margen) : undefined,
    },
    {
      icon: "receipt", label: "Ticket promedio", tono: "neutral",
      value: COP.format(ventas?.totales.ticketPromedio ?? 0),
      delta: ventas && previo ? variacion(ventas.totales.ticketPromedio, previo.totales.ticketPromedio) : null,
    },
  ];
  const vencida: Ind = {
    icon: "hand-coins", label: "Cartera vencida", tono: "warning",
    value: COP.format(cartera?.totales.vencido ?? 0),
    // Que la mora suba NO es una buena noticia: flecha arriba, color rojo.
    subirEsBueno: false,
    pie: cartera ? `de ${COP.format(cartera.totales.total)} en total` : undefined,
  };
  const indCartera: Ind[] = [
    vencida,
    { icon: "banknote", label: "Cartera corriente", tono: "success", value: COP.format(cartera?.totales.corriente ?? 0) },
    { icon: "hand-coins", label: "Cartera total", tono: "neutral", value: COP.format(cartera?.totales.total ?? 0) },
    {
      icon: "contact", label: "Clientes con saldo", tono: "neutral",
      value: NUM.format(cartera?.deudores.length ?? 0),
      pie: `${NUM.format(cartera?.porTramo.reduce((a, t) => a + t.cuentas, 0) ?? 0)} cuentas abiertas`,
    },
  ];

  /*
    La franja se queda SIEMPRE en un número que divide a doce (3 o 4). La ficha
    de renglones NO cuenta aquí: va con los paneles de más abajo. Contarla en
    esta fila fue el fallo de la primera versión — en «Resumen» pedía cinco
    cajas de tres carriles, o sea quince de doce, y la quinta caía sola a otra
    fila dejando un hueco de nueve.
  */
  const indicadores: Ind[] =
    vista === "cartera" ? indCartera : vista === "ventas" ? indVentas : [...indVentas, vencida];

  /** Segundo orden: se repasan, no se miran de frente. */
  const renglones =
    vista === "cartera"
      ? [
          { label: "Cartera corriente", value: COP.format(cartera?.totales.corriente ?? 0) },
          { label: "Clientes con saldo", value: NUM.format(cartera?.deudores.length ?? 0) },
          { label: "Cuentas abiertas", value: NUM.format(cartera?.porTramo.reduce((a, t) => a + t.cuentas, 0) ?? 0) },
        ]
      : [
          { label: "Ventas brutas", value: COP.format(ventas?.totales.ventasBrutas ?? 0) },
          { label: "Devoluciones", value: COP.format(ventas?.totales.devoluciones ?? 0) },
          { label: "Notas crédito", value: NUM.format(ventas?.totales.notasCredito ?? 0) },
          { label: "Costo de lo vendido", value: COP.format(margen?.totales.costo ?? 0) },
        ];

  /* ── Paneles ── */
  const panelVentas = (ancho: string, alto = 240): ReactNode => (
    <ChartCard
      key="serie" className={ancho}
      title={`Ventas de los últimos ${DIAS} días`}
      subtitle="Neto de devoluciones · contra el período anterior"
      vacio={ventas && !ventas.serie.length ? "Sin ventas en el período." : undefined}
    >
      {ventas ? <VentasPorDia datos={serieComparada} promedio={promedioDia} alto={alto} /> : <Esqueleto alto={alto} />}
    </ChartCard>
  );
  const panelPagos: Caja = (ancho) => (
    <ChartCard
      key="pagos" className={ancho} title="Cómo pagan" subtitle="Reparto del recaudo"
      vacio={ventas && !ventas.metodos.length ? "Sin pagos registrados." : undefined}
    >
      {ventas ? <RepartoPagos datos={ventas.metodos.map((m) => ({ nombre: METODO(m.metodo), valor: m.monto }))} /> : <Esqueleto alto={110} />}
    </ChartCard>
  );
  const panelTop: Caja = (ancho) => (
    <ChartCard
      key="top" className={ancho} title="Productos que más venden" subtitle="Por ingreso en el período"
      right={<Link href="/reportes/top" className="text-[12px] font-semibold text-brand hover:underline">Ver reporte</Link>}
      vacio={top && !top.length ? "Sin ventas en el período." : undefined}
    >
      {top ? <BarrasHorizontales datos={top.map((t) => ({ nombre: t.nombre, valor: t.ingreso }))} /> : <Esqueleto alto={240} />}
    </ChartCard>
  );
  const panelTramos: Caja = (ancho) => (
    <ChartCard
      key="tramos" className={ancho} title="Cartera por antigüedad" subtitle="Lo que deben los clientes, por tramo de mora"
      right={<Link href="/clientes/cartera" className="text-[12px] font-semibold text-brand hover:underline">Ver cartera</Link>}
      vacio={cartera && cartera.totales.total === 0 ? "Nadie debe nada ahora mismo." : undefined}
    >
      {cartera ? (
        <CarteraPorTramo
          datos={cartera.porTramo.map((t) => ({
            nombre: TRAMO(t.tramo), valor: t.saldo, cuentas: t.cuentas, vencido: t.tramo !== "corriente",
          }))}
        />
      ) : <Esqueleto alto={200} />}
    </ChartCard>
  );
  /* El ranking cierra a lo ancho: a media columna las barras quedan tan cortas
     que los puestos se ven casi iguales, y la distancia entre el primero y el
     último es lo único que un ranking aporta sobre una tabla. */
  const panelDeudores: Caja = (ancho) => (
    <ChartCard
      key="deudores" className={ancho} title="Quién debe más" subtitle="Saldo por cliente"
      vacio={cartera && !cartera.deudores.length ? "Ningún cliente tiene saldo." : undefined}
    >
      {cartera ? (
        <BarrasHorizontales
          datos={cartera.deudores.slice(0, 8).map((d) => ({ nombre: d.nombre, valor: d.saldo }))}
          alto={Math.max(160, Math.min(8, cartera.deudores.length) * 32)}
        />
      ) : <Esqueleto alto={200} />}
    </ChartCard>
  );

  /** Las cifras de segundo orden, en una caja: se repasan, no se miran de frente. */
  const fichaDetalle: Caja = (ancho) => (
    <FichaDeRenglones
      key="detalle"
      titulo={vista === "cartera" ? "Detalle de cartera" : "Detalle de ventas"}
      filas={renglones}
      className={ancho}
    />
  );

  /*
    RESUMEN CABE EN UNA PANTALLA.

    Antes las tres vistas enseñaban lo mismo con distinto filtro, y «Resumen»
    acababa siendo cinco filas: había que bajar para verlo entero, que es justo
    lo que un resumen no debe pedir. Ahora Resumen son DOS filas —las cifras y
    el gráfico que las explica— y la profundidad vive en las pestañas. Quien
    quiere el detalle lo pide; quien entra por la mañana ve cómo va el día sin
    tocar la rueda del ratón.
  */
  const composicion: { franja: Ind[]; filas: Caja[][] } =
    vista === "resumen"
      ? {
          franja: indicadores,
          // Una sola fila más: el gráfico a lo ancho y más alto, porque con
          // doce carriles la serie tiene sitio para respirar.
          filas: [[(ancho) => panelVentas(ancho, 300)]],
        }
      : vista === "ventas"
        ? {
            franja: indicadores,
            filas: [
              [(ancho) => panelVentas(ancho, 240), panelPagos],
              [panelTop, fichaDetalle],
            ],
          }
        : {
            franja: indicadores,
            filas: [[panelTramos, fichaDetalle], [panelDeudores]],
          };

  /* El reparto: en una fila de dos, el primero manda (8 carriles) si el otro es
     un acompañante estrecho; si son dos paneles equivalentes, mitad y mitad. */
  const anchosDe = (fila: Caja[], i: number): string[] => {
    if (fila.length === 1) return ["md:col-span-6 xl:col-span-12"];
    if (fila.length === 2 && i === 0 && vista === "ventas") {
      return ["md:col-span-6 xl:col-span-8", "md:col-span-6 xl:col-span-4"];
    }
    return fila.map(() => `md:col-span-6 ${carriles(fila.length)}`);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-bold text-text-primary">Cómo va el negocio</h2>
          <p className="text-[12px] text-text-tertiary">Últimos {DIAS} días · {nombre}</p>
        </div>
        <div className="flex rounded-lg border border-border-subtle bg-surface p-0.5">
          {([["resumen", "Resumen"], ["ventas", "Ventas"], ["cartera", "Cartera"]] as const).map(([k, etq]) => (
            <button
              key={k} onClick={() => setVista(k)} aria-pressed={vista === k}
              className={`rounded-md px-3 py-1.5 text-[12px] font-semibold transition-colors ${
                vista === k ? "bg-brand text-white" : "text-text-secondary hover:bg-surface-2"
              }`}
            >
              {etq}
            </button>
          ))}
        </div>
      </div>

      {incoherencias.length > 0 && (
        <div className="flex flex-col gap-1 rounded-xl border border-error-text/20 bg-error-soft px-4 py-3">
          <p className="flex items-center gap-1.5 text-[13px] font-bold text-error-text">
            <Icon name="alert-circle" size={15} /> Estas cifras no cuadran entre sí
          </p>
          {incoherencias.map((i) => <p key={i} className="text-[12px] text-error-text">{i}</p>)}
        </div>
      )}

      {fallos.length > 0 && (
        <div className="rounded-xl border border-warning/20 bg-warning-soft px-4 py-3 text-[12px] text-warning-text">
          No se pudo traer todo: {fallos.join(" · ")}
        </div>
      )}

      {/* Cargando son cajas fantasma con la FORMA de las que vienen: un
          «Cargando…» suelto donde va a haber un mosaico hace saltar la página
          entera cuando llegan los datos. */}
      {cargando ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-6 xl:grid-cols-12">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="md:col-span-3 xl:col-span-3"><Esqueleto alto={150} /></div>
          ))}
          <div className="md:col-span-6 xl:col-span-8"><Esqueleto alto={320} /></div>
          <div className="md:col-span-6 xl:col-span-4"><Esqueleto alto={320} /></div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-6 xl:grid-cols-12">
          {/* Franja de cifras: la primera, destacada. La ficha de renglones
              cuenta como una más para que la fila sume doce. */}
          {composicion.franja.map((ind, i) => (
            <StatTile
              key={ind.label}
              {...ind}
              destacada={i === 0}
              className={`md:col-span-3 ${carriles(composicion.franja.length)}`}
            />
          ))}

          {composicion.filas.map((fila, i) => {
            const anchos = anchosDe(fila, i);
            return (
              <Fragment key={i}>
                {fila.map((caja, j) => (
                  <Fragment key={j}>{caja(anchos[j]!)}</Fragment>
                ))}
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
