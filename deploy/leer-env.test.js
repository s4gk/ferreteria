/**
 * Pruebas del lector de `.env` que alimenta a pm2.
 *
 *   node --test deploy/leer-env.test.js
 *
 * Existen por un fallo real: el parser no quitaba los comentarios en línea, así
 * que `SENTRY_ENV=""   # p. ej. production` llegaba al proceso como
 * `"   # p. ej. production`. Este archivo es el único punto por donde entran
 * TODAS las credenciales a los procesos de pm2; un error aquí no lo ve nadie
 * hasta que una integración falla en producción sin explicación.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { leerEnv, sinVacios } = require('./leer-env');

function conArchivo(contenido, fn) {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'leerenv-')), '.env');
  fs.writeFileSync(ruta, contenido);
  try {
    return fn(ruta);
  } finally {
    fs.rmSync(path.dirname(ruta), { recursive: true, force: true });
  }
}

test('lee pares simples', () => {
  conArchivo('UNO=alfa\nDOS=beta\n', (r) => {
    assert.deepStrictEqual(leerEnv(r), { UNO: 'alfa', DOS: 'beta' });
  });
});

test('quita comillas simples y dobles', () => {
  conArchivo('A="con espacios"\nB=\'otro\'\n', (r) => {
    assert.deepStrictEqual(leerEnv(r), { A: 'con espacios', B: 'otro' });
  });
});

test('REGRESIÓN: quita el comentario en línea de un valor entrecomillado', () => {
  conArchivo('SENTRY_ENV=""                # p. ej. production\n', (r) => {
    assert.strictEqual(leerEnv(r).SENTRY_ENV, '');
  });
});

test('REGRESIÓN: quita el comentario en línea de un valor sin comillas', () => {
  conArchivo('MODO=produccion   # el de verdad\n', (r) => {
    assert.strictEqual(leerEnv(r).MODO, 'produccion');
  });
});

test('un # DENTRO de comillas es parte del valor (contraseñas)', () => {
  conArchivo('CLAVE="a#b#c"   # el comentario sí se va\n', (r) => {
    assert.strictEqual(leerEnv(r).CLAVE, 'a#b#c');
  });
});

test('un # pegado al texto no abre comentario', () => {
  conArchivo('TAG=version#3\n', (r) => {
    assert.strictEqual(leerEnv(r).TAG, 'version#3');
  });
});

test('ignora líneas de comentario y vacías', () => {
  conArchivo('# encabezado\n\nUNO=1\n   # otro\n', (r) => {
    assert.deepStrictEqual(leerEnv(r), { UNO: '1' });
  });
});

test('un valor puede contener signos igual', () => {
  conArchivo('URL=postgres://u:p@h/db?a=1&b=2\n', (r) => {
    assert.strictEqual(leerEnv(r).URL, 'postgres://u:p@h/db?a=1&b=2');
  });
});

test('archivo inexistente devuelve vacío, u obliga si se pide', () => {
  assert.deepStrictEqual(leerEnv('/no/existe/.env'), {});
  assert.throws(() => leerEnv('/no/existe/.env', { obligatorio: true }));
});

test('sinVacios quita cadenas vacías y nulos, conserva "0" y false', () => {
  assert.deepStrictEqual(
    sinVacios({ a: '', b: null, c: undefined, d: '0', e: 'x' }),
    { d: '0', e: 'x' },
  );
});
