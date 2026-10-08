import { AuditoriaService } from './auditoria.service';

/**
 * Verificación de la cadena de auditoría.
 *
 * El caso que da nombre a este archivo es el primero: bajo concurrencia varias
 * filas comparten el mismo milisegundo en `creadoEn`. El verificador antiguo
 * recorría ordenando por esa fecha y denunciaba una ruptura que no existía —lo
 * destapó la prueba de carga del POS con 150 ventas simultáneas—. Ahora recorre
 * siguiendo los enlaces, así que el orden de inserción da igual.
 */
describe('AuditoriaService.verificar', () => {
  /** Construye una cadena válida de n filas, todas con el MISMO instante. */
  function cadena(n: number, creadoEn = new Date('2026-08-01T10:00:00.000Z')) {
    const svc = new AuditoriaService({} as never);
    const calcular = (svc as unknown as { calcularHash: (r: unknown) => string }).calcularHash.bind(svc);
    const filas: Record<string, unknown>[] = [];
    let hashPrevio: string | null = null;
    for (let i = 0; i < n; i++) {
      const base = {
        hashPrevio,
        usuarioId: 'u1',
        accion: 'CREAR',
        entidad: 'ventas',
        entidadId: `f${i}`,
        detalle: { i },
        creadoEn,
      };
      const hash = calcular(base);
      filas.push({ id: `id${i}`, ...base, hash });
      hashPrevio = hash;
    }
    return { svc, filas };
  }

  function conFilas(svc: AuditoriaService, filas: unknown[]) {
    (svc as unknown as { prisma: unknown }).prisma = {
      auditoria: { findMany: async () => filas },
    };
    return svc;
  }

  it('valida una cadena correcta aunque todas las filas compartan el milisegundo', async () => {
    const { svc, filas } = cadena(50);
    const r = await conFilas(svc, filas).verificar();
    expect(r).toEqual({ ok: true, total: 50, verificadas: 50 });
  });

  it('no depende del orden en que la base devuelva las filas', async () => {
    const { svc, filas } = cadena(30);
    const barajadas = [...filas].reverse();
    const r = await conFilas(svc, barajadas).verificar();
    expect(r.ok).toBe(true);
    expect(r.verificadas).toBe(30);
  });

  it('detecta una fila alterada', async () => {
    const { svc, filas } = cadena(10);
    (filas[4] as { accion: string }).accion = 'ACCION_FALSIFICADA';
    const r = await conFilas(svc, filas).verificar();
    expect(r.ok).toBe(false);
    expect(r.rota?.motivo).toMatch(/alterad/i);
    expect(r.verificadas).toBe(4);
  });

  it('detecta que se borró un eslabón intermedio', async () => {
    const { svc, filas } = cadena(10);
    filas.splice(5, 1);
    const r = await conFilas(svc, filas).verificar();
    expect(r.ok).toBe(false);
    expect(r.rota?.motivo).toMatch(/fuera de la cadena/i);
  });

  it('detecta que se borró el primer registro', async () => {
    const { svc, filas } = cadena(10);
    filas.shift();
    const r = await conFilas(svc, filas).verificar();
    expect(r.ok).toBe(false);
    expect(r.rota?.motivo).toMatch(/primer registro/i);
  });

  it('detecta una cadena bifurcada (dos filas colgando del mismo eslabón)', async () => {
    const { svc, filas } = cadena(10);
    const clon = { ...(filas[6] as object), id: 'intruso' };
    filas.push(clon as Record<string, unknown>);
    const r = await conFilas(svc, filas).verificar();
    expect(r.ok).toBe(false);
    expect(r.rota?.motivo).toMatch(/bifurcad/i);
  });

  it('acepta una bitácora vacía', async () => {
    const { svc } = cadena(0);
    const r = await conFilas(svc, []).verificar();
    expect(r).toEqual({ ok: true, total: 0, verificadas: 0 });
  });
});
