import { limpiar, limpiarCuerpo } from './instrument';

/**
 * Redacción de lo que se envía a Sentry.
 *
 * Estos tests existen por un fallo REAL encontrado probando contra un Sentry
 * falso local: Sentry entrega `request.data` como texto crudo, no como objeto,
 * así que la limpieza no lo tocaba y **la contraseña del usuario viajaba en
 * claro** hasta un servicio de terceros. Un error de monitoreo que filtra
 * credenciales es peor que no tener monitoreo.
 */
describe('Redacción de datos enviados a Sentry', () => {
  describe('limpiar (objetos)', () => {
    it('redacta credenciales sin importar la mayúscula', () => {
      const r = limpiar({ Password: 'hola', TOKEN: 'abc', Authorization: 'Bearer x' }) as Record<string, unknown>;
      expect(r).toEqual({ Password: '[redactado]', TOKEN: '[redactado]', Authorization: '[redactado]' });
    });

    it('redacta datos personales (Ley 1581): cédula, teléfono, correo', () => {
      const r = limpiar({ documento: '74123456', telefono: '3155551212', email: 'a@b.co' }) as Record<string, unknown>;
      expect(Object.values(r)).toEqual(['[redactado]', '[redactado]', '[redactado]']);
    });

    it('conserva lo que sí sirve para depurar', () => {
      const r = limpiar({ productoId: 'abc', cantidad: 5, sku: 'CEM-50' }) as Record<string, unknown>;
      expect(r).toEqual({ productoId: 'abc', cantidad: 5, sku: 'CEM-50' });
    });

    it('baja por objetos anidados y por arreglos', () => {
      const r = limpiar({ lineas: [{ sku: 'X', clave: 'secreta' }], meta: { nivel: { token: 't' } } }) as {
        lineas: Array<Record<string, unknown>>; meta: { nivel: Record<string, unknown> };
      };
      expect(r.lineas[0]).toEqual({ sku: 'X', clave: '[redactado]' });
      expect(r.meta.nivel.token).toBe('[redactado]');
    });

    it('no se cuelga con estructuras muy profundas', () => {
      let hondo: Record<string, unknown> = { password: 'x' };
      for (let i = 0; i < 50; i++) hondo = { nivel: hondo };
      expect(() => limpiar(hondo)).not.toThrow();
    });

    it('deja pasar valores que no son objetos', () => {
      expect(limpiar('texto')).toBe('texto');
      expect(limpiar(42)).toBe(42);
      expect(limpiar(null)).toBeNull();
    });
  });

  describe('limpiarCuerpo (lo que manda Sentry de verdad)', () => {
    it('REGRESIÓN: parsea el cuerpo en texto y redacta dentro', () => {
      // Así llega `request.data`: una cadena, no un objeto.
      const crudo = JSON.stringify({ password: 'secreta123', documento: '74123456', producto: 'Cemento' });
      const limpio = JSON.parse(limpiarCuerpo(crudo) as string);
      expect(limpio.password).toBe('[redactado]');
      expect(limpio.documento).toBe('[redactado]');
      expect(limpio.producto).toBe('Cemento'); // lo útil se conserva
    });

    it('redacta entero un cuerpo que no se puede inspeccionar', () => {
      // No es JSON: no hay forma de saber qué trae, así que no se envía.
      expect(limpiarCuerpo('usuario=admin&password=secreta')).toBe('[redactado]');
    });

    it('sigue funcionando cuando ya viene como objeto', () => {
      expect(limpiarCuerpo({ token: 'x', sku: 'A' })).toEqual({ token: '[redactado]', sku: 'A' });
    });

    it('no inventa datos donde no hay cuerpo', () => {
      expect(limpiarCuerpo(undefined)).toBeUndefined();
      expect(limpiarCuerpo(null)).toBeNull();
    });
  });
});
