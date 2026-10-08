import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { HandoffProvider, HandoffRequest } from '@s4gk/wa-agent';
import { NotificacionesService } from '../notificaciones/notificaciones.service';

/**
 * Pasar la conversación a una persona de verdad.
 *
 * ── Por qué existe ──────────────────────────────────────────────────────────
 * El agente venía ofreciendo «¿le paso el dato con alguien del almacén?» varias
 * veces por conversación —y desde que se le ajustó el tono lo ofrece más—, pero
 * no había nada al otro lado: nadie se enteraba. Un cliente que acepta y se
 * queda esperando una respuesta que no va a llegar sale peor de lo que entró; es
 * la única cosa que el bot hacía y que un vendedor jamás haría.
 *
 * ── Las dos mitades del traspaso ────────────────────────────────────────────
 * 1. AVISAR a quien tiene que atender. Va por el mismo canal de notificaciones
 *    que usa el resto del ERP, así que si no hay credenciales de WhatsApp queda
 *    registrado en el log y `simulado: true`, igual que un correo de factura.
 * 2. CALLARSE. Mientras una persona atiende, el motor no responde: un bot
 *    hablando encima del asesor estorba y delata que nadie está leyendo.
 *
 * ── Lo que NO se hace, y es a propósito ─────────────────────────────────────
 * · Si no hay a quién avisar, `escalate` FALLA. El motor lo entiende y le dice a
 *   la persona que no pudo pasarla, en vez de dejarla en un limbo donde el bot
 *   se calló y el humano nunca se enteró. Prometer menos es lo correcto: por eso
 *   el motor solo recibe este proveedor cuando hay destinatarios configurados
 *   (ver `AgenteService`), y sin ellos el agente ni siquiera ofrece el traspaso.
 * · El estado vive en memoria del proceso, como la memoria del agente: alcanza
 *   para un despliegue de una instancia. Con varias, este es el puerto que se
 *   cambia —por uno contra la base o Redis— sin tocar el motor.
 * · CADUCA. Si el asesor no libera la conversación, a las dos horas el agente
 *   vuelve a responder solo. Sin esa caducidad, un traspaso olvidado deja al
 *   cliente hablándole a un número mudo para siempre, que es peor que no haber
 *   escalado nunca.
 */
@Injectable()
export class TraspasoService implements HandoffProvider {
  private readonly logger = new Logger(TraspasoService.name);
  /** convKey → desde cuándo y por qué la atiende una persona. */
  private readonly enManosDeAlguien = new Map<string, { desde: number; motivo: string }>();

  constructor(
    private readonly config: ConfigService,
    private readonly notificaciones: NotificacionesService,
  ) {}

  /** A quién se le avisa. Sin esto no hay traspaso posible. */
  private get destinatarios(): string[] {
    return String(this.config.get<string>('WHATSAPP_TRASPASO_AVISO') ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
  }

  /** ¿Hay alguien al otro lado? Lo consulta `AgenteService` antes de ofrecerlo. */
  get configurado(): boolean {
    return this.destinatarios.length > 0;
  }

  private get minutos(): number {
    return Number(this.config.get('WHATSAPP_TRASPASO_MIN')) || 120;
  }

  async escalate(req: HandoffRequest): Promise<void> {
    const destinos = this.destinatarios;
    if (!destinos.length) {
      // Lanzar es la respuesta correcta: el motor NO marca la conversación como
      // atendida y le dice a la persona que no pudo pasarla. Callarse sin haber
      // avisado a nadie sería el peor de los dos finales.
      throw new Error('No hay destinatarios de traspaso configurados (WHATSAPP_TRASPASO_AVISO).');
    }

    const telefono = req.convKey.split(':').pop() ?? req.convKey;
    const quien =
      req.user.meta?.invitado === true ? `un cliente (${telefono})` : `${req.user.name} (${telefono})`;
    const cuerpo =
      `🙋 Traspaso de WhatsApp\n\n${quien} necesita a una persona.\n` +
      `Motivo: ${req.reason}\n\n` +
      `Escríbale a wa.me/${telefono}. El bot no responderá esa conversación ` +
      `durante ${this.minutos} minutos.`;

    const envios = await Promise.all(
      destinos.map((destino) =>
        this.notificaciones
          .enviar({ canal: 'whatsapp', destino, cuerpo })
          .catch((e: Error) => ({
            ok: false,
            simulado: false,
            proveedor: 'error',
            destino,
            mensaje: e.message,
          })),
      ),
    );

    // Si NINGUNO salió, tampoco se calla: se falla y la persona se entera.
    if (!envios.some((e) => e.ok)) {
      throw new Error(
        `No se pudo avisar a nadie: ${envios.map((e) => e.mensaje ?? 'sin detalle').join(' · ')}`,
      );
    }

    this.enManosDeAlguien.set(req.convKey, { desde: Date.now(), motivo: req.reason });
    this.logger.log(
      `Traspaso de ${req.convKey} · motivo: ${req.reason} · avisados ` +
        `${envios.filter((e) => e.ok).length}/${destinos.length}` +
        `${envios.some((e) => e.simulado) ? ' (simulado: sin credenciales de WhatsApp)' : ''}`,
    );
  }

  isHuman(convKey: string): boolean {
    const abierta = this.enManosDeAlguien.get(convKey);
    if (!abierta) return false;
    if (Date.now() - abierta.desde > this.minutos * 60 * 1000) {
      this.enManosDeAlguien.delete(convKey);
      this.logger.log(
        `Traspaso de ${convKey} caducado a los ${this.minutos} min: el agente vuelve a responder.`,
      );
      return false;
    }
    return true;
  }

  release(convKey: string): void {
    if (this.enManosDeAlguien.delete(convKey)) {
      this.logger.log(`Traspaso de ${convKey} liberado: el agente vuelve a responder.`);
    }
  }

  /** Lo que hay abierto ahora mismo, para el endpoint de administración. */
  enCurso(): Array<{ convKey: string; motivo: string; desde: string; minutos: number }> {
    return [...this.enManosDeAlguien.entries()]
      .filter(([convKey]) => this.isHuman(convKey))
      .map(([convKey, v]) => ({
        convKey,
        motivo: v.motivo,
        desde: new Date(v.desde).toISOString(),
        minutos: Math.round((Date.now() - v.desde) / 60000),
      }));
  }
}
