/**
 * Política de contraseñas.
 *
 * Deliberadamente corta y explicable: longitud real por encima de todo (es lo
 * que de verdad frena un ataque por fuerza bruta), más un puñado de descartes
 * obvios. Nada de exigir símbolos raros, que solo empuja a la gente a escribir
 * la clave en un papel pegado al monitor.
 */

export const MIN_LONGITUD_PASSWORD = 10;

/** Claves que aparecen en cualquier diccionario de ataque. */
const PROHIBIDAS = [
  'admin1234',
  'contrasena',
  'contraseña',
  '1234567890',
  'password',
  'ferreteria',
  'qwertyuiop',
];

/**
 * Devuelve el motivo del rechazo, o `null` si la contraseña es aceptable.
 * El motivo va tal cual al usuario, así que se escribe en español y en
 * términos de lo que tiene que hacer.
 */
export function validarPassword(
  password: string,
  contexto?: { email?: string; nombre?: string },
): string | null {
  const pass = password ?? '';

  if (pass.length < MIN_LONGITUD_PASSWORD) {
    return `La contraseña debe tener al menos ${MIN_LONGITUD_PASSWORD} caracteres.`;
  }
  if (!/[a-zA-Z]/.test(pass) || !/\d/.test(pass)) {
    return 'La contraseña debe combinar letras y números.';
  }

  const normal = pass.toLowerCase();
  if (PROHIBIDAS.some((p) => normal === p || normal.startsWith(p))) {
    return 'Esa contraseña es demasiado común. Elige otra.';
  }
  if (/^(.)\1+$/.test(pass)) {
    return 'La contraseña no puede ser un solo carácter repetido.';
  }

  // Que no sea, básicamente, su propio usuario.
  const local = contexto?.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 3 && normal.includes(local)) {
    return 'La contraseña no puede contener tu usuario de correo.';
  }
  const nombre = contexto?.nombre?.trim().toLowerCase();
  if (nombre && nombre.length >= 4 && normal.includes(nombre)) {
    return 'La contraseña no puede contener tu nombre.';
  }

  return null;
}
