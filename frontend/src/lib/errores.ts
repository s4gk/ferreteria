/**
 * Mensaje legible a partir de lo que devuelve la API.
 *
 * El backend responde los errores como JSON de Nest:
 *
 *     {"message":"Stock insuficiente: disponible 5, requiere 8","error":"Conflict","statusCode":409}
 *
 * y las pantallas venían haciendo `throw new Error(await res.text())`, así que
 * el cajero terminaba leyendo las llaves y el `statusCode` en medio del aviso.
 * El texto que escribe el backend ya está redactado para él —en español y con
 * las cifras del caso—; lo único que faltaba era sacarlo del sobre.
 *
 * `message` puede llegar como cadena o como lista (los errores de validación de
 * class-validator mandan una por campo); se unen con «·» para no perder ninguno.
 */
export function mensajeDeError(e: unknown, porDefecto = "No se pudo completar la operación."): string {
  const crudo = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  if (!crudo.trim()) return porDefecto;

  try {
    const cuerpo = JSON.parse(crudo) as { message?: string | string[] };
    const m = cuerpo.message;
    if (Array.isArray(m) && m.length) return m.join(" · ");
    if (typeof m === "string" && m.trim()) return m;
  } catch {
    // No era JSON: puede ser un texto plano del proxy, un timeout o un HTML de
    // error. Se sigue con el crudo, que al menos dice algo.
  }

  // Respuesta recortada (varias vistas truncan el cuerpo antes de lanzarlo), así
  // que el JSON no cierra y el parse falla. Se rescata el `message` a mano.
  const suelto = /"message"\s*:\s*"([^"]+)"/.exec(crudo);
  if (suelto?.[1]) return suelto[1];

  // Un HTML entero en pantalla no ayuda a nadie.
  if (/^\s*</.test(crudo)) return porDefecto;

  return crudo.length > 300 ? `${crudo.slice(0, 300)}…` : crudo;
}
