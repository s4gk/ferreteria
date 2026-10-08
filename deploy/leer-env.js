/**
 * Lector de archivos .env para las configuraciones de pm2.
 *
 * pm2 NO lee archivos .env: el entorno de cada proceso es exactamente lo que
 * diga el bloque `env` del ecosystem. Además la API corre con `cwd: apps/api`,
 * así que el ConfigModule de Nest tampoco encuentra el `.env` de la raíz.
 * Resultado: una credencial pegada en `.env` no llegaba al proceso.
 *
 * Este helper cierra ese hueco — el ecosystem lee el archivo de secretos y lo
 * inyecta explícitamente. Se usa desde:
 *   - ecosystem.config.js            → .env.secretos (entorno demo/revisión)
 *   - ecosystem.<instancia>.config.js → .env.<instancia> (cada producción)
 */
const fs = require('fs');

/**
 * Parsea un archivo estilo .env (KEY=valor, admite comillas y comentarios).
 * Si el archivo no existe devuelve {} — la ausencia de credenciales es un
 * estado válido: los adaptadores caen solos a modo simulado.
 */
function leerEnv(ruta, { obligatorio = false } = {}) {
  if (!fs.existsSync(ruta)) {
    if (obligatorio) throw new Error(`No existe el archivo de secretos: ${ruta}`);
    return {};
  }
  return Object.fromEntries(
    fs
      .readFileSync(ruta, 'utf8')
      .split('\n')
      .map((linea) => linea.trim())
      .filter((linea) => linea && !linea.startsWith('#') && linea.includes('='))
      .map((linea) => {
        const corte = linea.indexOf('=');
        const clave = linea.slice(0, corte).trim();
        return [clave, valorDe(linea.slice(corte + 1).trim())];
      }),
  );
}

/**
 * Extrae el valor de la parte derecha de un `KEY=valor`.
 *
 * ⚠️ Esto antes era un `.replace(/^["']|["']$/g, '')` y **no quitaba los
 * comentarios en línea**, aunque la documentación decía que sí. Con
 * `SENTRY_ENV=""   # p. ej. production` el proceso recibía literalmente
 * `"                     # p. ej. production` como entorno. Se descubrió porque
 * el endpoint de observabilidad lo mostró; en una variable menos visible habría
 * pasado desapercibido durante meses.
 *
 * Un `#` DENTRO de comillas sí es parte del valor: una contraseña puede
 * contenerlo perfectamente.
 */
function valorDe(bruto) {
  const comilla = bruto[0];
  if (comilla === '"' || comilla === "'") {
    const cierre = bruto.indexOf(comilla, 1);
    // Sin comilla de cierre se toma el resto tal cual (archivo mal escrito).
    return cierre === -1 ? bruto.slice(1) : bruto.slice(1, cierre);
  }
  // Sin comillas: el comentario empieza en un `#` precedido de espacio, o al
  // principio. Un `#` pegado a texto (p. ej. `clave#1`) es parte del valor.
  const comentario = bruto.search(/(^|\s)#/);
  return (comentario === -1 ? bruto : bruto.slice(0, comentario)).trim();
}

/**
 * Quita las claves vacías o indefinidas.
 *
 * Importante para los adaptadores: resuelven sus valores por omisión con `??`,
 * que NO trata la cadena vacía como ausente. Inyectar `KAPSO_BASE_URL=''`
 * dejaría la URL base en blanco y rompería el envío en vez de usar el default.
 */
function sinVacios(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, valor]) => valor !== '' && valor != null));
}

module.exports = { leerEnv, sinVacios };
