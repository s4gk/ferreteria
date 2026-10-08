import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AgentUser, IdentityResolver } from '@s4gk/wa-agent';
import { permisosDelRol } from '@ferreteria/db';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Resuelve el número que escribe a un usuario del ERP.
 *
 * Es el primer control de seguridad Y de costo del agente: el motor de
 * `@s4gk/wa-agent` no responde —ni llama al modelo— a un número que esto
 * devuelva como `null`. Un desconocido escribiendo al número de la empresa no
 * gasta un token ni recibe contestación.
 *
 * El usuario resuelto trae sus permisos RBAC reales, así que el bot enseña
 * exactamente lo mismo que esa persona ve dentro del sistema: un cajero no
 * consulta la cartera por WhatsApp si tampoco puede en el POS.
 */
@Injectable()
export class IdentidadService implements IdentityResolver {
  private readonly logger = new Logger(IdentidadService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Modo demostración: con `WHATSAPP_BOT_INVITADO=on`, un número no vinculado se
   * atiende como invitado de SOLO LECTURA en vez de ignorarse. Existe porque en
   * una demo no hay tiempo de vincular teléfonos, y viene apagado por defecto:
   * encenderlo en producción es abrir las consultas del negocio a cualquiera que
   * conozca el número.
   */
  private get invitadoActivo(): boolean {
    return String(this.config.get('WHATSAPP_BOT_INVITADO') ?? 'off').toLowerCase() === 'on';
  }

  async resolveUser(phone: string): Promise<AgentUser | null> {
    const telefono = String(phone ?? '').replace(/\D/g, '');
    if (!telefono) return null;

    const usuario = await this.prisma.usuario.findUnique({
      where: { telefonoWhatsapp: telefono },
      include: { roles: { include: { rol: { include: { permisos: { include: { permiso: true } } } } } } },
    });

    if (usuario?.activo) {
      // Los permisos se aplanan desde los roles, igual que hace el login: una
      // sola fuente de verdad para la web y para WhatsApp.
      const permisos = [
        ...new Set(usuario.roles.flatMap((ur) => ur.rol.permisos.map((rp) => rp.permiso.clave))),
      ];
      return {
        id: usuario.id,
        name: usuario.nombre,
        permissions: permisos,
        meta: { email: usuario.email, roles: usuario.roles.map((r) => r.rol.nombre) },
      };
    }

    if (usuario && !usuario.activo) {
      this.logger.warn(`El teléfono ${telefono} pertenece a un usuario inactivo; se ignora.`);
      return null;
    }

    if (this.invitadoActivo) {
      this.logger.log(`Número ${telefono} sin vincular; atendido como CLIENTE.`);
      return {
        id: `invitado:${telefono}`,
        name: 'Invitado',
        // Los permisos salen del rol CLIENTE del catálogo, no de una lista
        // escrita aquí: así el día que se toque el rol, esto lo sigue solo.
        //
        // Hasta el 2026-08-21 esta lista traía además `reportes.leer` y
        // `cartera.gestionar`, de modo que cualquiera que supiera el número
        // podía pedir «¿quién me debe?» y recibir a los deudores con nombre y
        // saldo. `rbac.spec.ts` impide que vuelva a colarse.
        permissions: [...permisosDelRol('CLIENTE')],
        meta: { invitado: true },
      };
    }

    return null;
  }
}
