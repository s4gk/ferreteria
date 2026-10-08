import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MinLength } from 'class-validator';

export class LoginDto {
  @ApiProperty({ example: 'admin@ferreteria.local' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'admin1234' })
  @IsString()
  @MinLength(8)
  password!: string;

  /** Código TOTP de 6 dígitos, requerido si el usuario tiene 2FA activo. */
  @ApiProperty({ required: false, example: '123456' })
  @IsOptional()
  @IsString()
  codigo?: string;
}

export class CodigoTotpDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'El código debe ser 6 dígitos' })
  codigo!: string;
}

export class RegisterDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  nombre!: string;

  @ApiProperty()
  @IsString()
  @MinLength(8)
  password!: string;
}

export class RefreshDto {
  @ApiProperty()
  @IsString()
  refreshToken!: string;
}

export class CambiarPasswordDto {
  @ApiProperty({ description: 'Contraseña actual (la provisional en el primer ingreso)' })
  @IsString()
  actual!: string;

  @ApiProperty({ description: 'Nueva contraseña' })
  @IsString()
  @MinLength(10)
  nueva!: string;
}
