import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { CurrentUser, UsuarioActual } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { AuthService } from './auth.service';
import { CambiarPasswordDto, CodigoTotpDto, LoginDto, RefreshDto, RegisterDto } from './dto/auth.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  // Límite estricto: el cupo general (cientos de req/min) no sirve de freno
  // contra fuerza bruta. Complementa al lockout por usuario del AuthService.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Public()
  @Post('login')
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto, req.ip, req.headers['user-agent']);
  }

  @Public()
  @Post('refresh')
  refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    return this.auth.refresh(dto.refreshToken, req.ip, req.headers['user-agent']);
  }

  @Post('logout')
  async logout(@Body() dto: RefreshDto, @Req() req: Request) {
    await this.auth.logout(dto.refreshToken, req.ip);
    return { ok: true };
  }

  @Post('register')
  @RequierePermisos('usuarios.administrar')
  @ApiBearerAuth()
  register(@Body() dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Post('me')
  @ApiBearerAuth()
  me(@CurrentUser() user: UsuarioActual) {
    return this.auth.perfil(user);
  }

  /** Cambio de contraseña por el propio usuario (y salida de la clave provisional). */
  @Post('cambiar-password')
  @ApiBearerAuth()
  cambiarPassword(
    @CurrentUser() user: UsuarioActual,
    @Body() dto: CambiarPasswordDto,
    @Req() req: Request,
  ) {
    return this.auth.cambiarPassword(user.id, dto, req.ip);
  }

  // ── 2FA (TOTP) — el usuario gestiona su propio segundo factor ──

  @Get('2fa/estado')
  @ApiBearerAuth()
  estado2fa(@CurrentUser() user: UsuarioActual) {
    return this.auth.estado2fa(user.id);
  }

  @Post('2fa/setup')
  @ApiBearerAuth()
  setup2fa(@CurrentUser() user: UsuarioActual) {
    return this.auth.iniciar2fa(user.id);
  }

  @Post('2fa/enable')
  @ApiBearerAuth()
  enable2fa(@CurrentUser() user: UsuarioActual, @Body() dto: CodigoTotpDto, @Req() req: Request) {
    return this.auth.activar2fa(user.id, dto.codigo, req.ip);
  }

  @Post('2fa/disable')
  @ApiBearerAuth()
  disable2fa(@CurrentUser() user: UsuarioActual, @Body() dto: CodigoTotpDto, @Req() req: Request) {
    return this.auth.desactivar2fa(user.id, dto.codigo, req.ip);
  }
}
