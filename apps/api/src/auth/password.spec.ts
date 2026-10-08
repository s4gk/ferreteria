import { MIN_LONGITUD_PASSWORD, validarPassword } from './password';

describe('validarPassword', () => {
  it('acepta una contraseña razonable', () => {
    expect(validarPassword('miClaveReal2026')).toBeNull();
  });

  it('rechaza las más cortas que el mínimo', () => {
    const corta = 'a1'.repeat(Math.floor((MIN_LONGITUD_PASSWORD - 1) / 2));
    expect(validarPassword(corta)).toMatch(/al menos/);
  });

  it('exige mezclar letras y números', () => {
    expect(validarPassword('solamenteletras')).toMatch(/letras y números/);
    expect(validarPassword('1234567890123')).toMatch(/letras y números/);
  });

  it('rechaza las claves de diccionario, incluso alargadas', () => {
    expect(validarPassword('admin1234')).not.toBeNull();
    expect(validarPassword('admin1234xx')).toMatch(/demasiado común/);
    expect(validarPassword('password123')).toMatch(/demasiado común/);
  });

  it('rechaza un solo carácter repetido', () => {
    expect(validarPassword('aaaaaaaaaaaa')).not.toBeNull();
  });

  it('no deja usar el propio usuario ni el nombre como contraseña', () => {
    expect(validarPassword('maria12345', { email: 'maria@ferreteria.local' })).toMatch(/usuario de correo/);
    expect(validarPassword('joseperez99', { nombre: 'Jose Perez' })).toBeNull(); // el nombre completo no aparece
    expect(validarPassword('jose perez99', { nombre: 'Jose Perez' })).toMatch(/tu nombre/);
  });

  it('tolera entradas vacías sin explotar', () => {
    expect(validarPassword('')).toMatch(/al menos/);
    expect(validarPassword(undefined as unknown as string)).toMatch(/al menos/);
  });
});
