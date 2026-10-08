import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';
import { CambiarPasswordDto, LoginDto, RegisterDto } from './dto/auth.dto';
import { validarPassword } from './password';
import { generarSecretoTotp, otpauthUri, verificarTotp } from './totp';

/** Se lanza cuando el usuario tiene 2FA activo y falta/no cuadra el código. */
export class DosFactoresRequeridoException extends UnauthorizedException {
  constructor() {
    super({ message: 'Código de verificación requerido', code: '2FA_REQUERIDO' });
  }
}

const MAX_INTENTOS = 5;
const LOCKOUT_MINUTOS = 15;

export interface TokensRespuesta {
  accessToken: string;
  refreshToken: string;
  /**
   * `true` cuando la clave es provisional (recién creada por administración o
   * por el instalador). El front obliga a cambiarla antes de dejar operar.
   */
  debeCambiarPassword?: boolean;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async register(dto: RegisterDto) {
    const passwordHash = await argon2.hash(dto.password);
    const usuario = await this.prisma.usuario.create({
      data: { email: dto.email, nombre: dto.nombre, passwordHash },
    });
    return { id: usuario.id, email: usuario.email, nombre: usuario.nombre };
  }

  async login(dto: LoginDto, ip?: string, userAgent?: string): Promise<TokensRespuesta> {
    const usuario = await this.prisma.usuario.findUnique({ where: { email: dto.email } });
    if (!usuario || !usuario.activo) {
      await this.auditoria.registrar({
        usuarioId: usuario?.id ?? null,
        accion: 'LOGIN_FALLIDO',
        entidad: 'auth',
        entidadId: usuario?.id ?? null,
        detalle: { email: dto.email, motivo: usuario ? 'usuario inactivo' : 'usuario inexistente' },
        ip,
      });
      throw new UnauthorizedException('Credenciales inválidas');
    }

    if (usuario.bloqueadoHasta && usuario.bloqueadoHasta > new Date()) {
      await this.auditoria.registrar({
        usuarioId: usuario.id,
        accion: 'LOGIN_FALLIDO',
        entidad: 'auth',
        entidadId: usuario.id,
        detalle: { email: dto.email, motivo: 'bloqueado por intentos fallidos' },
        ip,
      });
      throw new ForbiddenException('Usuario bloqueado temporalmente por intentos fallidos');
    }

    const ok = await argon2.verify(usuario.passwordHash, dto.password);
    if (!ok) {
      await this.registrarIntentoFallido(usuario.id, usuario.intentosFallidos);
      await this.auditoria.registrar({
        usuarioId: usuario.id,
        accion: 'LOGIN_FALLIDO',
        entidad: 'auth',
        entidadId: usuario.id,
        detalle: { email: dto.email, motivo: 'contraseña incorrecta' },
        ip,
      });
      throw new UnauthorizedException('Credenciales inválidas');
    }

    // 2FA: si está activo, exige un código TOTP válido antes de emitir tokens.
    if (usuario.twoFactorActivo && usuario.twoFactorSecret) {
      if (!verificarTotp(usuario.twoFactorSecret, dto.codigo ?? '')) {
        await this.auditoria.registrar({
          usuarioId: usuario.id,
          accion: 'LOGIN_FALLIDO',
          entidad: 'auth',
          entidadId: usuario.id,
          detalle: { email: dto.email, motivo: dto.codigo ? 'código 2FA inválido' : '2FA requerido' },
          ip,
        });
        throw new DosFactoresRequeridoException();
      }
    }

    await this.prisma.usuario.update({
      where: { id: usuario.id },
      data: { intentosFallidos: 0, bloqueadoHasta: null, ultimoLogin: new Date() },
    });

    const tokens = await this.emitirTokens(usuario.id, ip, userAgent);
    await this.auditoria.registrar({
      usuarioId: usuario.id,
      accion: 'LOGIN',
      entidad: 'auth',
      entidadId: usuario.id,
      detalle: { email: usuario.email },
      ip,
    });
    return { ...tokens, debeCambiarPassword: usuario.debeCambiarPassword };
  }

  /**
   * Perfil del usuario autenticado. El JWT ya trae identidad, roles y permisos;
   * esto añade los estados que pueden cambiar dentro de la misma sesión (clave
   * provisional, 2FA) leyéndolos de la base, para no depender de reemitir el token.
   */
  async perfil(user: { id: string; email: string; roles: string[]; permisos: string[] }) {
    const u = await this.prisma.usuario.findUnique({
      where: { id: user.id },
      select: { debeCambiarPassword: true, twoFactorActivo: true, nombre: true },
    });
    // La política de 2FA obligatorio vive en el entorno (una instancia por
    // cliente). Se resuelve aquí para que el front sepa que tiene que llevar al
    // administrador al alta del segundo factor, en vez de dejarlo chocar contra 403.
    const exige2fa =
      String(this.config.get('EXIGIR_2FA_ADMIN') ?? 'off').toLowerCase() === 'on';
    const twoFactorActivo = u?.twoFactorActivo ?? false;

    return {
      ...user,
      nombre: u?.nombre,
      debeCambiarPassword: u?.debeCambiarPassword ?? false,
      twoFactorActivo,
      debeActivar2fa: exige2fa && (user.roles ?? []).includes('ADMIN') && !twoFactorActivo,
    };
  }

  /**
   * Cambio de contraseña por el propio usuario. Es también la salida del estado
   * "clave provisional": al cambiarla se limpia `debeCambiarPassword`.
   */
  async cambiarPassword(usuarioId: string, dto: CambiarPasswordDto, ip?: string) {
    const usuario = await this.prisma.usuario.findUnique({ where: { id: usuarioId } });
    if (!usuario) throw new UnauthorizedException('Usuario no encontrado');

    if (!(await argon2.verify(usuario.passwordHash, dto.actual))) {
      await this.auditoria.registrar({
        usuarioId,
        accion: 'PASSWORD_CAMBIO_FALLIDO',
        entidad: 'auth',
        entidadId: usuarioId,
        detalle: { motivo: 'contraseña actual incorrecta' },
        ip,
      });
      throw new UnauthorizedException('La contraseña actual no es correcta');
    }

    if (dto.nueva === dto.actual) {
      throw new BadRequestException('La nueva contraseña debe ser distinta de la actual');
    }
    const motivo = validarPassword(dto.nueva, { email: usuario.email, nombre: usuario.nombre });
    if (motivo) throw new BadRequestException(motivo);

    await this.prisma.usuario.update({
      where: { id: usuarioId },
      data: { passwordHash: await argon2.hash(dto.nueva), debeCambiarPassword: false },
    });
    await this.auditoria.registrar({
      usuarioId,
      accion: 'PASSWORD_CAMBIADA',
      entidad: 'auth',
      entidadId: usuarioId,
      detalle: { email: usuario.email },
      ip,
    });
    return { ok: true };
  }

  /** Rotación de refresh tokens: el viejo se revoca y se emite uno nuevo. */
  async refresh(refreshToken: string, ip?: string, userAgent?: string): Promise<TokensRespuesta> {
    const tokenHash = this.hashToken(refreshToken);
    const registro = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });

    if (!registro || registro.revocadoEn || registro.expiraEn < new Date()) {
      throw new UnauthorizedException('Refresh token inválido');
    }

    await this.prisma.refreshToken.update({
      where: { id: registro.id },
      data: { revocadoEn: new Date() },
    });

    return this.emitirTokens(registro.usuarioId, ip, userAgent, registro.id);
  }

  async logout(refreshToken: string, ip?: string): Promise<void> {
    const tokenHash = this.hashToken(refreshToken);
    const registro = await this.prisma.refreshToken
      .update({ where: { tokenHash }, data: { revocadoEn: new Date() } })
      .catch(() => undefined);
    if (registro) {
      await this.auditoria.registrar({
        usuarioId: registro.usuarioId,
        accion: 'LOGOUT',
        entidad: 'auth',
        entidadId: registro.usuarioId,
        ip,
      });
    }
  }

  // ── Internos ──

  private async emitirTokens(
    usuarioId: string,
    ip?: string,
    userAgent?: string,
    reemplazaId?: string,
  ): Promise<TokensRespuesta> {
    const { roles, permisos, email, dosFactores } = await this.cargarRolesYPermisos(usuarioId);

    const accessToken = await this.jwt.signAsync(
      // `dosFactores` viaja en el token para que el guard de 2FA obligatorio
      // no tenga que consultar la base en cada petición.
      { sub: usuarioId, email, roles, permisos, dosFactores },
      {
        secret: this.config.getOrThrow<string>('JWT_SECRET'),
        expiresIn: Number(this.config.get('JWT_ACCESS_TTL') ?? 900),
      },
    );

    const refreshToken = randomBytes(48).toString('hex');
    const ttl = Number(this.config.get('JWT_REFRESH_TTL') ?? 2592000);
    const creado = await this.prisma.refreshToken.create({
      data: {
        usuarioId,
        tokenHash: this.hashToken(refreshToken),
        expiraEn: new Date(Date.now() + ttl * 1000),
        ip,
        userAgent,
      },
    });

    if (reemplazaId) {
      await this.prisma.refreshToken.update({
        where: { id: reemplazaId },
        data: { reemplazadoPor: creado.id },
      });
    }

    return { accessToken, refreshToken };
  }

  private async cargarRolesYPermisos(usuarioId: string) {
    const usuario = await this.prisma.usuario.findUniqueOrThrow({
      where: { id: usuarioId },
      include: {
        roles: { include: { rol: { include: { permisos: { include: { permiso: true } } } } } },
      },
    });
    const roles = usuario.roles.map((ur) => ur.rol.nombre);
    const permisos = [
      ...new Set(
        usuario.roles.flatMap((ur) => ur.rol.permisos.map((rp) => rp.permiso.clave)),
      ),
    ];
    return { email: usuario.email, roles, permisos, dosFactores: usuario.twoFactorActivo };
  }

  private async registrarIntentoFallido(usuarioId: string, intentosActuales: number): Promise<void> {
    const intentos = intentosActuales + 1;
    const data: { intentosFallidos: number; bloqueadoHasta?: Date } = { intentosFallidos: intentos };
    if (intentos >= MAX_INTENTOS) {
      data.bloqueadoHasta = new Date(Date.now() + LOCKOUT_MINUTOS * 60 * 1000);
    }
    await this.prisma.usuario.update({ where: { id: usuarioId }, data });
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  // ── 2FA (TOTP) ──

  /** Estado 2FA del usuario (para la UI). */
  async estado2fa(usuarioId: string): Promise<{ activo: boolean }> {
    const u = await this.prisma.usuario.findUniqueOrThrow({
      where: { id: usuarioId },
      select: { twoFactorActivo: true },
    });
    return { activo: u.twoFactorActivo };
  }

  /**
   * Genera un secreto pendiente (no activa el 2FA aún) y devuelve el URI
   * otpauth para el QR. Se confirma con `activar2fa` + un código válido.
   */
  async iniciar2fa(usuarioId: string): Promise<{ secret: string; otpauth: string }> {
    const u = await this.prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } });
    if (u.twoFactorActivo) {
      throw new ForbiddenException('El 2FA ya está activo. Desactívalo primero para regenerarlo.');
    }
    const secret = generarSecretoTotp();
    await this.prisma.usuario.update({
      where: { id: usuarioId },
      data: { twoFactorSecret: secret },
    });
    return { secret, otpauth: otpauthUri(secret, u.email, 'Ferretería ERP') };
  }

  /** Confirma el secreto pendiente con un código y activa el 2FA. */
  async activar2fa(usuarioId: string, codigo: string, ip?: string): Promise<{ activo: boolean }> {
    const u = await this.prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } });
    if (!u.twoFactorSecret) {
      throw new UnauthorizedException('Primero genera el código QR (setup).');
    }
    if (!verificarTotp(u.twoFactorSecret, codigo)) {
      throw new UnauthorizedException('Código inválido. Revisa la hora del dispositivo.');
    }
    await this.prisma.usuario.update({
      where: { id: usuarioId },
      data: { twoFactorActivo: true },
    });
    await this.auditoria.registrar({
      usuarioId,
      accion: '2FA_ACTIVADO',
      entidad: 'auth',
      entidadId: usuarioId,
      detalle: { email: u.email },
      ip,
    });
    return { activo: true };
  }

  /** Desactiva el 2FA (exige un código válido para evitar abuso de sesión). */
  async desactivar2fa(usuarioId: string, codigo: string, ip?: string): Promise<{ activo: boolean }> {
    const u = await this.prisma.usuario.findUniqueOrThrow({ where: { id: usuarioId } });
    if (!u.twoFactorActivo || !u.twoFactorSecret) {
      throw new ForbiddenException('El 2FA no está activo.');
    }
    if (!verificarTotp(u.twoFactorSecret, codigo)) {
      throw new UnauthorizedException('Código inválido.');
    }
    await this.prisma.usuario.update({
      where: { id: usuarioId },
      data: { twoFactorActivo: false, twoFactorSecret: null },
    });
    await this.auditoria.registrar({
      usuarioId,
      accion: '2FA_DESACTIVADO',
      entidad: 'auth',
      entidadId: usuarioId,
      detalle: { email: u.email },
      ip,
    });
    return { activo: false };
  }
}
