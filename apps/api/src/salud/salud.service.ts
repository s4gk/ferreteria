import { Injectable, Logger } from '@nestjs/common';
import { readFile, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';
import { RetencionesService } from '../ventas/retenciones.service';

/** Severidad de un chequeo. `alerta` = hay que actuar hoy; `aviso` = vigilar. */
export type NivelSalud = 'ok' | 'aviso' | 'alerta';

export interface ChequeoSalud {
  clave: string;
  titulo: string;
  nivel: NivelSalud;
  resumen: string;
  /** Datos crudos para que la UI muestre el detalle sin recalcular nada. */
  detalle?: Record<string, unknown>;
}

const BACKUP_DIR = process.env.BACKUP_DIR || join(homedir(), '.local/ferreteria-backups');
/** La DIAN exige legalizar los documentos en contingencia dentro de 48 h. */
const HORAS_LIMITE_DIAN = 48;
/** Un turno abierto más que esto casi siempre es un turno que alguien olvidó cerrar. */
const HORAS_TURNO_COLGADO = 16;

@Injectable()
export class SaludService {
  private readonly logger = new Logger(SaludService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly retencionesConfig: RetencionesService,
  ) {}

  /**
   * Radiografía del sistema para el administrador.
   *
   * Cada chequeo se ejecuta aislado: si uno falla, se reporta como alerta y los
   * demás siguen. Un panel de salud que se cae entero por un chequeo roto es
   * exactamente lo que no queremos.
   */
  async sistema(): Promise<{ nivel: NivelSalud; verificadoEn: string; chequeos: ChequeoSalud[] }> {
    const chequeos = await Promise.all([
      this.protegido('backup', 'Copias de seguridad', () => this.backup()),
      this.protegido('kardex', 'Integridad del inventario', () => this.kardex()),
      this.protegido('dian', 'Documentos ante la DIAN', () => this.dian()),
      this.protegido('auditoria', 'Cadena de auditoría', () => this.cadenaAuditoria()),
      this.protegido('cartera', 'Saldos de cartera', () => this.cartera()),
      this.protegido('turnos', 'Turnos de caja', () => this.turnos()),
      this.protegido('retenciones', 'Retenciones', () => this.retenciones()),
      this.protegido('disco', 'Espacio en disco', () => this.disco()),
    ]);

    const peor: NivelSalud = chequeos.some((c) => c.nivel === 'alerta')
      ? 'alerta'
      : chequeos.some((c) => c.nivel === 'aviso')
        ? 'aviso'
        : 'ok';

    return { nivel: peor, verificadoEn: new Date().toISOString(), chequeos };
  }

  private async protegido(
    clave: string,
    titulo: string,
    fn: () => Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>>,
  ): Promise<ChequeoSalud> {
    try {
      return { clave, titulo, ...(await fn()) };
    } catch (e) {
      this.logger.error(`Chequeo "${clave}" falló: ${(e as Error).message}`);
      return {
        clave,
        titulo,
        nivel: 'alerta',
        resumen: 'No se pudo verificar (revisar logs del servidor).',
        detalle: { error: (e as Error).message },
      };
    }
  }

  /** Lee el resultado que deja `scripts/backup-check.sh`. */
  private async backup(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    let json: {
      ok?: boolean;
      verificadoEn?: string;
      edadHoras?: number | null;
      archivo?: string;
      backupsConservados?: number | null;
      problemas?: string[];
    };
    try {
      json = JSON.parse(await readFile(join(BACKUP_DIR, 'estado-check.json'), 'utf8'));
    } catch {
      return {
        nivel: 'alerta',
        resumen: 'No hay reporte de backups. La verificación diaria no está corriendo.',
      };
    }

    // Que el reporte exista no basta: si el chequeo dejó de correr, el reporte
    // envejece y seguiría diciendo "ok" para siempre.
    const horasDesdeChequeo = json.verificadoEn
      ? (Date.now() - new Date(json.verificadoEn).getTime()) / 3_600_000
      : Infinity;
    if (horasDesdeChequeo > 48) {
      return {
        nivel: 'alerta',
        resumen: `La verificación de backups no corre hace ${Math.floor(horasDesdeChequeo)} h.`,
        detalle: json as Record<string, unknown>,
      };
    }

    const problemas = json.problemas ?? [];
    if (!json.ok || problemas.length) {
      return {
        nivel: 'alerta',
        resumen: problemas[0] ?? 'Los backups tienen problemas.',
        detalle: json as Record<string, unknown>,
      };
    }

    // Que el archivo exista y se lea no prueba que sirva para volver a operar.
    // Eso lo dice el simulacro de restauración, que corre una vez al mes.
    const drill = await this.ultimoDrill();

    return {
      nivel: drill?.ok === false ? 'alerta' : 'ok',
      resumen:
        drill?.ok === false
          ? 'El último simulacro de restauración falló: el backup podría no servir.'
          : `Último backup de hace ${json.edadHoras ?? '?'} h · ${json.backupsConservados ?? '?'} conservados.` +
            (drill ? ` Restauración probada el ${new Date(drill.verificadoEn).toLocaleDateString('es-CO')}.` : ''),
      detalle: { ...json, simulacroRestauracion: drill ?? 'todavía no se ha corrido' },
    };
  }

  /** Resultado del último simulacro de restauración, si lo hubo. */
  private async ultimoDrill(): Promise<{
    ok: boolean;
    verificadoEn: string;
    archivo?: string;
    problemas?: string[];
  } | null> {
    try {
      return JSON.parse(await readFile(join(BACKUP_DIR, 'estado-drill.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /**
   * Invariante del kardex append-only: el saldo de cada producto/bodega tiene que
   * ser exactamente la suma de sus movimientos. `cantidad` ya viene con signo
   * (las salidas son negativas), por eso la suma es directa.
   *
   * Un descuadre aquí significa que el inventario dejó de ser auditable.
   */
  private async kardex(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    const filas = await this.prisma.$queryRaw<
      { producto: string; bodega: string; saldo: number; movimientos: number }[]
    >`
      SELECT p.nombre AS producto,
             b.nombre AS bodega,
             s.cantidad::float8 AS saldo,
             COALESCE(m.suma, 0)::float8 AS movimientos
      FROM saldo_inventario s
      JOIN producto p ON p.id = s.producto_id
      JOIN bodega b ON b.id = s.bodega_id
      LEFT JOIN (
        SELECT producto_id, bodega_id, SUM(cantidad) AS suma
        FROM movimiento_inventario GROUP BY producto_id, bodega_id
      ) m ON m.producto_id = s.producto_id AND m.bodega_id = s.bodega_id
      WHERE s.cantidad <> COALESCE(m.suma, 0)
      LIMIT 20`;

    if (filas.length) {
      return {
        nivel: 'alerta',
        resumen: `${filas.length} descuadre(s) entre el saldo y el kardex.`,
        detalle: { descuadres: filas },
      };
    }
    const total = await this.prisma.saldoInventario.count();
    return { nivel: 'ok', resumen: `${total} saldos cuadran con el kardex.` };
  }

  /** Documentos que la DIAN todavía no aceptó, con el plazo legal de 48 h. */
  private async dian(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    const pendientes = await this.prisma.documentoFiscal.findMany({
      where: { estado: { in: ['PENDIENTE_TRANSMISION', 'CONTINGENCIA', 'RECHAZADO'] } },
      select: { id: true, tipo: true, prefijo: true, numero: true, estado: true, creadoEn: true, intentos: true },
      orderBy: { creadoEn: 'asc' },
      take: 50,
    });

    if (!pendientes.length) return { nivel: 'ok', resumen: 'Todos los documentos están al día.' };

    const limite = Date.now() - HORAS_LIMITE_DIAN * 3_600_000;
    const vencidos = pendientes.filter((d) => d.creadoEn.getTime() < limite);

    return {
      nivel: vencidos.length ? 'alerta' : 'aviso',
      resumen: vencidos.length
        ? `${vencidos.length} documento(s) llevan más de ${HORAS_LIMITE_DIAN} h sin legalizar (plazo DIAN vencido).`
        : `${pendientes.length} documento(s) pendientes de transmisión.`,
      detalle: { pendientes: pendientes.length, vencidos: vencidos.length, documentos: pendientes.slice(0, 10) },
    };
  }

  private async cadenaAuditoria(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    const r = await this.auditoria.verificar();
    return r.ok
      ? { nivel: 'ok', resumen: `Cadena íntegra (${r.verificadas} de ${r.total} registros).` }
      : {
          nivel: 'alerta',
          resumen: r.rota?.motivo ?? 'La cadena de auditoría fue alterada.',
          detalle: r as unknown as Record<string, unknown>,
        };
  }

  /**
   * `tercero.saldo_cartera` es un campo derivado del que depende el cupo de
   * crédito: si se desvía, el sistema fía de más o bloquea a quien no debe.
   */
  private async cartera(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    const filas = await this.prisma.$queryRaw<
      { nombre: string; registrado: number; real: number }[]
    >`
      SELECT t.nombre,
             t.saldo_cartera::float8 AS registrado,
             COALESCE(c.suma, 0)::float8 AS real
      FROM tercero t
      LEFT JOIN (
        SELECT tercero_id, SUM(saldo) AS suma FROM cuenta_por_cobrar GROUP BY tercero_id
      ) c ON c.tercero_id = t.id
      WHERE t.saldo_cartera <> COALESCE(c.suma, 0)
      LIMIT 20`;

    if (filas.length) {
      return {
        nivel: 'alerta',
        resumen: `${filas.length} cliente(s) con el saldo de cartera desviado.`,
        detalle: { desviados: filas, comoCorregir: 'POST /cartera/verificar/corregir' },
      };
    }
    return { nivel: 'ok', resumen: 'Los saldos de cartera cuadran con las cuentas por cobrar.' };
  }

  /** Turnos que quedaron abiertos: el efectivo de esas cajas no está arqueado. */
  private async turnos(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    const limite = new Date(Date.now() - HORAS_TURNO_COLGADO * 3_600_000);
    const colgados = await this.prisma.turnoCaja.findMany({
      where: { estado: 'ABIERTO', abiertoEn: { lt: limite } },
      select: { id: true, abiertoEn: true, caja: { select: { nombre: true } }, cajero: { select: { nombre: true } } },
      take: 20,
    });
    const abiertos = await this.prisma.turnoCaja.count({ where: { estado: 'ABIERTO' } });

    if (colgados.length) {
      return {
        nivel: 'aviso',
        resumen: `${colgados.length} turno(s) llevan más de ${HORAS_TURNO_COLGADO} h abiertos sin arquear.`,
        detalle: { colgados },
      };
    }
    return { nivel: 'ok', resumen: abiertos ? `${abiertos} turno(s) abiertos, todos recientes.` : 'Sin turnos abiertos.' };
  }

  /**
   * Conceptos de retención encendidos que NO van a retener: les falta el UVT
   * del año o son de un tipo que no aplica en la venta. Es un descuadre
   * silencioso —la factura sale bien, el certificado del cliente no— y por eso
   * merece salir en el panel y no solo en la pantalla de configuración.
   */
  private async retenciones(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    const avisos = await this.retencionesConfig.diagnostico();
    const [activos, total] = await Promise.all([
      this.prisma.conceptoRetencion.count({ where: { activo: true } }),
      this.prisma.conceptoRetencion.count(),
    ]);

    if (avisos.length) {
      return {
        nivel: 'aviso',
        resumen: `${avisos.length} concepto(s) activos no se están aplicando.`,
        detalle: { avisos },
      };
    }
    if (activos) {
      return { nivel: 'ok', resumen: `${activos} concepto(s) de retención activos y bien configurados.` };
    }
    // Distinguir "no hay nada" de "hay catálogo pero apagado" importa: lo
    // segundo suele ser un concepto que alguien desactivó y nadie volvió a
    // encender, y el efecto —facturar completo a quien nos retiene— es el
    // mismo descuadre que esto vino a cerrar.
    return {
      nivel: 'ok',
      resumen: total
        ? `${total} concepto(s) en el catálogo, ninguno activo: las facturas se cobran completas.`
        : 'Sin retenciones configuradas: las facturas se cobran completas.',
    };
  }

  private async disco(): Promise<Omit<ChequeoSalud, 'clave' | 'titulo'>> {
    const fs = await statfs(BACKUP_DIR);
    const libresGb = (fs.bsize * fs.bavail) / 1024 ** 3;
    const totalGb = (fs.bsize * fs.blocks) / 1024 ** 3;
    const pctLibre = (libresGb / totalGb) * 100;
    const resumen = `${libresGb.toFixed(1)} GB libres de ${totalGb.toFixed(0)} GB (${pctLibre.toFixed(0)} %).`;

    if (pctLibre < 5) return { nivel: 'alerta', resumen: `Queda muy poco espacio: ${resumen}` };
    if (pctLibre < 15) return { nivel: 'aviso', resumen: `Espacio bajo: ${resumen}` };
    return { nivel: 'ok', resumen };
  }
}
