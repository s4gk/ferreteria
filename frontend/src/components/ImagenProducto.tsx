"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { useAuth } from "@/context/AuthProvider";

/**
 * Foto de un producto.
 *
 * El id no se puede poner en un `<img src>` a secas: la ruta exige sesión, y el
 * navegador no manda la cabecera de autorización en la petición de una imagen.
 * Se pide con `fetch` —igual que cualquier otra llamada— y se pinta desde un
 * objeto en memoria, lo que además permite enseñar un marcador en vez de un
 * icono roto cuando el producto no tiene foto.
 *
 * NO SE BAJA LO QUE NO SE VE
 *
 * `loading="lazy"` en el `<img>` no serviría de nada: cuando ese `<img>` existe
 * la foto YA se bajó —es un `blob:` en memoria— y al navegador no le queda nada
 * que aplazar. Así que el aplazamiento lo hace este componente: hasta que el
 * hueco no se acerca a la pantalla, no hay petición. En un catálogo de miles de
 * SKUs eso es la diferencia entre bajar doce fotos y bajarlas todas.
 *
 * Las URL creadas se guardan en un mapa de módulo porque la misma miniatura se
 * monta y desmonta cada vez que se teclea en el buscador del POS: sin la caché,
 * cada pulsación volvería a pedir las mismas fotos.
 */
const cache = new Map<string, string>();

export function ImagenProducto({
  productoId,
  version,
  alt,
  className = "",
  rounded = "rounded-md",
  icono = "package",
  iconoSize = 16,
}: {
  productoId: string;
  /** Cambia al reemplazar la foto: obliga a saltarse la caché. */
  version?: string | number;
  alt: string;
  className?: string;
  /**
   * Redondeo del hueco. Se pasa aparte de `className` porque compite con el
   * `rounded-md` de la base: dos utilidades del mismo grupo de Tailwind ganan
   * por orden de la hoja, no por orden en el atributo, así que no basta con
   * añadir `rounded-none` desde fuera. Cadena vacía = esquinas rectas (lo que
   * quiere la ficha de la rejilla, que ya recorta el contenedor).
   */
  rounded?: string;
  /** Qué dibujar cuando no hay foto. */
  icono?: string;
  /**
   * Tamaño del icono de relleno. 16 px sirve para la miniatura de una lista,
   * pero en la ficha grande de la rejilla del mostrador se pierde: el hueco
   * mide 230 px y el icono hay que verlo desde el otro lado del mostrador.
   */
  iconoSize?: number;
}) {
  const { authFetch } = useAuth();
  const hueco = useRef<HTMLSpanElement>(null);
  const clave = `${productoId}@${version ?? ""}`;
  const [url, setUrl] = useState<string | null>(() => cache.get(clave) ?? null);
  const [falló, setFalló] = useState(false);
  const [cerca, setCerca] = useState(() => cache.has(clave));

  useEffect(() => {
    const nodo = hueco.current;
    if (cerca || !nodo) return;

    /*
      Si el hueco YA está a la vista, se pide y punto. Esto no es una
      optimización: es la red de seguridad del aplazamiento. Un observador que
      por lo que sea no dispare —el elemento nace dentro de un contenedor que
      aún no tiene tamaño, el navegador no lo trae— deja la foto sin pedir para
      siempre, y el síntoma es que NO se ve ninguna imagen en ninguna parte.
      Mejor una petición de más que un catálogo mudo.
    */
    const MARGEN = 300;
    const caja = nodo.getBoundingClientRect();
    const yaVisible =
      caja.bottom > -MARGEN &&
      caja.top < (window.innerHeight || 0) + MARGEN &&
      caja.right > -MARGEN &&
      caja.left < (window.innerWidth || 0) + MARGEN;
    if (yaVisible || typeof IntersectionObserver === "undefined") {
      setCerca(true);
      return;
    }

    // 300 px de margen para que la foto llegue ANTES de entrar en pantalla y no
    // se vea aparecer de golpe.
    const obs = new IntersectionObserver(
      (entradas) => { if (entradas.some((e) => e.isIntersecting)) setCerca(true); },
      { rootMargin: `${MARGEN}px` },
    );
    obs.observe(nodo);
    return () => obs.disconnect();
  }, [cerca]);

  useEffect(() => {
    if (!cerca || url || falló) return;
    let vivo = true;
    void authFetch(`/inventario/productos/${productoId}/imagen`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const blob = await r.blob();
        const u = URL.createObjectURL(blob);
        cache.set(clave, u);
        if (vivo) setUrl(u);
      })
      .catch(() => { if (vivo) setFalló(true); });
    return () => { vivo = false; };
  }, [cerca, url, falló, authFetch, productoId, clave]);

  return (
    <span
      ref={hueco}
      className={`flex items-center justify-center overflow-hidden ${rounded} ${
        url ? "bg-white" : "bg-surface-2"
      } ${className}`}
    >
      {url ? (
        // `<img>` a secas y no `next/image`: la fuente es un blob de memoria, no
        // una URL que el optimizador pueda resolver en el servidor.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={alt} className="h-full w-full object-contain" />
      ) : (
        <Icon name={icono} size={iconoSize} className="text-text-tertiary opacity-40" />
      )}
    </span>
  );
}

/**
 * Reduce una foto ANTES de subirla, en el propio navegador.
 *
 * Se hace aquí y no en el servidor porque no hay una librería de imágenes
 * instalada en el API (`sharp` es un módulo nativo y no se pudo añadir en este
 * entorno). La ventaja de paso es que por la red viajan ~30 KB en vez de los
 * 4 MB que suelta un teléfono, que en el mostrador es lo que se nota.
 *
 * 400 px de lado mayor: el POS la pinta a 40 px y la ficha del producto a 200,
 * así que da de sobra incluso en pantallas de mucha densidad.
 */
export async function reducirImagen(archivo: File, ladoMayor = 400): Promise<Blob> {
  const bitmap = await createImageBitmap(archivo);
  const escala = Math.min(1, ladoMayor / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * escala));
  const h = Math.max(1, Math.round(bitmap.height * escala));

  const lienzo = document.createElement("canvas");
  lienzo.width = w;
  lienzo.height = h;
  const ctx = lienzo.getContext("2d");
  if (!ctx) throw new Error("El navegador no permitió procesar la imagen");
  // Fondo blanco: un PNG con transparencia sobre JPEG saldría con fondo negro.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  return new Promise((resolver, rechazar) => {
    lienzo.toBlob(
      (b) => (b ? resolver(b) : rechazar(new Error("No se pudo convertir la imagen"))),
      "image/jpeg",
      0.8,
    );
  });
}
