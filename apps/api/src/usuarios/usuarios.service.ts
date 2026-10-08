import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import Decimal from 'decimal.js';
import { validarPassword } from '../auth/password';
import { PrismaService } from '../prisma/prisma.service';
import { ActualizarUsuarioDto, CrearUsuarioDto } from './dto/usuarios.dto';

@Injectable()
export class UsuariosService {
  constructor(private readonly prisma: PrismaService) {}

  /** Usuarios con su rol y la caja asignada (sin exponer el hash). */
  async listar() {
    const usuarios = await this.prisma.usuario.findMany({
      orderBy: { creadoEn: 'asc' },
      include: {
        roles: { include: { rol: { select: { nombre: true } } } },
        cajaAsignada: {
          select: { id: true, nombre: true, fondoBase: true, bodega: { select: { nombre: true } } },
        },
      },
    });
    return usuarios.map((u) => ({
      id: u.id,
      email: u.email,
      nombre: u.nombre,
      activo: u.activo,
      ultimoLogin: u.ultimoLogin,
      roles: u.roles.map((r) => r.rol.nombre),
      cajaAsignada: u.cajaAsignada,
      telefonoWhatsapp: u.telefonoWhatsapp,
    }));
  }

  listarRoles() {
    return this.prisma.rol.findMany({ orderBy: { nombre: 'asc' }, select: { id: true, nombre: true, descripcion: true } });
  }

  private async rolId(nombre: string): Promise<string> {
    const rol = await this.prisma.rol.findUnique({ where: { nombre } });
    if (!rol) throw new BadRequestException(`Rol "${nombre}" no existe`);
    return rol.id;
  }

  /**
   * Deja el teléfono como lo va a buscar el bot.
   *
   * `IdentidadService.resolveUser` hace `phone.replace(/\D/g, '')` sobre lo que
   * llega de WhatsApp y busca ESE valor exacto, así que si aquí se guardara
   * «+57 300 123 4567» no casaría nunca y el usuario seguiría entrando como
   * invitado sin que nada avisara. Se guarda solo dígitos y, si viene un móvil
   * colombiano de 10 cifras, se le antepone el indicativo 57 — que es como
   * Meta entrega el remitente.
   *
   * Devuelve `null` para desvincular (cadena vacía).
   */
  private async telefonoWhatsapp(valor: string, usuarioId?: string): Promise<string | null> {
    const digitos = valor.replace(/\D/g, '');
    if (!digitos) return null;

    const normalizado = /^3\d{9}$/.test(digitos) ? `57${digitos}` : digitos;
    if (normalizado.length < 10 || normalizado.length > 15) {
      throw new BadRequestException(
        `"${valor}" no parece un número de WhatsApp. Escríbelo con indicativo, por ejemplo 573001234567.`,
      );
    }

    // El campo es único en la base: sin esta comprobación el choque saldría
    // como un error de Prisma en crudo en mitad de la pantalla.
    const dueno = await this.prisma.usuario.findUnique({
      where: { telefonoWhatsapp: normalizado },
      select: { id: true, nombre: true },
    });
    if (dueno && dueno.id !== usuarioId) {
      throw new BadRequestException(
        `Ese teléfono ya está vinculado a ${dueno.nombre}. Un número de WhatsApp solo puede pertenecer a un usuario.`,
      );
    }
    return normalizado;
  }

  /** Si se asigna caja con base, la base se fija en la caja (control interno). */
  private async aplicarBase(cajaAsignadaId?: string, fondoBase?: number) {
    if (cajaAsignadaId && fondoBase != null) {
      await this.prisma.caja.update({
        where: { id: cajaAsignadaId },
        data: { fondoBase: new Decimal(fondoBase).toFixed(2) },
      });
    }
  }

  async crear(dto: CrearUsuarioDto) {
    const existe = await this.prisma.usuario.findUnique({ where: { email: dto.email } });
    if (existe) throw new BadRequestException('Ya existe un usuario con ese correo');

    const rolId = await this.rolId(dto.rol);
    if (dto.cajaAsignadaId) {
      const caja = await this.prisma.caja.findUnique({ where: { id: dto.cajaAsignadaId } });
      if (!caja) throw new NotFoundException('Caja asignada no encontrada');
    }

    const motivo = validarPassword(dto.password, { email: dto.email, nombre: dto.nombre });
    if (motivo) throw new BadRequestException(motivo);

    const passwordHash = await argon2.hash(dto.password);
    const usuario = await this.prisma.usuario.create({
      data: {
        email: dto.email,
        nombre: dto.nombre,
        passwordHash,
        // La clave que fija administración es provisional: el usuario está
        // obligado a cambiarla en su primer ingreso, así nadie más la conoce.
        debeCambiarPassword: true,
        cajaAsignadaId: dto.cajaAsignadaId || null,
        telefonoWhatsapp:
          dto.telefonoWhatsapp !== undefined ? await this.telefonoWhatsapp(dto.telefonoWhatsapp) : null,
        roles: { create: { rolId } },
      },
    });
    await this.aplicarBase(dto.cajaAsignadaId, dto.fondoBase);
    return this.obtener(usuario.id);
  }

  async actualizar(id: string, dto: ActualizarUsuarioDto) {
    const usuario = await this.prisma.usuario.findUnique({ where: { id } });
    if (!usuario) throw new NotFoundException('Usuario no encontrado');

    const data: Record<string, unknown> = {};
    if (dto.nombre !== undefined) data.nombre = dto.nombre;
    if (dto.activo !== undefined) data.activo = dto.activo;
    if (dto.password) {
      const motivo = validarPassword(dto.password, { email: usuario.email, nombre: dto.nombre ?? usuario.nombre });
      if (motivo) throw new BadRequestException(motivo);
      data.passwordHash = await argon2.hash(dto.password);
      // Un reseteo hecho por administración vuelve a dejar la clave provisional.
      data.debeCambiarPassword = true;
    }
    if (dto.cajaAsignadaId !== undefined) {
      data.cajaAsignadaId = dto.cajaAsignadaId ? dto.cajaAsignadaId : null;
    }
    if (dto.telefonoWhatsapp !== undefined) {
      data.telefonoWhatsapp = await this.telefonoWhatsapp(dto.telefonoWhatsapp, id);
    }

    // Cambio de rol: se reemplaza el set de roles por el nuevo (single-rol).
    if (dto.rol) {
      const rolId = await this.rolId(dto.rol);
      await this.prisma.usuarioRol.deleteMany({ where: { usuarioId: id } });
      await this.prisma.usuarioRol.create({ data: { usuarioId: id, rolId } });
    }

    await this.prisma.usuario.update({ where: { id }, data });
    await this.aplicarBase(dto.cajaAsignadaId || usuario.cajaAsignadaId || undefined, dto.fondoBase);
    return this.obtener(id);
  }

  private async obtener(id: string) {
    const list = await this.listar();
    return list.find((u) => u.id === id);
  }
}
