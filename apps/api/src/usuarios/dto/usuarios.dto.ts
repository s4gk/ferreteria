import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Min,
  MinLength,
} from 'class-validator';

export class CrearUsuarioDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  nombre!: string;

  @ApiProperty({ minLength: 10 })
  @IsString()
  @MinLength(10)
  password!: string;

  @ApiProperty({ description: 'Nombre del rol: ADMIN, CAJERO, BODEGUERO, VENDEDOR…' })
  @IsString()
  rol!: string;

  @ApiPropertyOptional({ description: 'Caja que abrirá (solo para cajeros)' })
  @IsOptional()
  @IsString()
  cajaAsignadaId?: string;

  @ApiPropertyOptional({ description: 'Base de efectivo de esa caja (la define administración)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  fondoBase?: number;

  @ApiPropertyOptional({
    description:
      'Teléfono de WhatsApp con indicativo, solo dígitos (573001234567). Es lo que vincula a este usuario con el bot; sin él escribe como invitado de solo lectura. Cadena vacía para desvincular.',
    example: '573001234567',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9+\-\s()]{0,20}$/, { message: 'El teléfono solo admite números, espacios, +, - y paréntesis' })
  telefonoWhatsapp?: string;
}

export class ActualizarUsuarioDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  nombre?: string;

  @ApiPropertyOptional({ minLength: 8 })
  @IsOptional()
  @IsString()
  @MinLength(10)
  password?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  rol?: string;

  @ApiPropertyOptional({ description: 'Caja asignada; enviar cadena vacía para quitarla' })
  @IsOptional()
  @IsString()
  cajaAsignadaId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  fondoBase?: number;

  @ApiPropertyOptional({
    description:
      'Teléfono de WhatsApp con indicativo, solo dígitos (573001234567). Es lo que vincula a este usuario con el bot; sin él escribe como invitado de solo lectura. Cadena vacía para desvincular.',
    example: '573001234567',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9+\-\s()]{0,20}$/, { message: 'El teléfono solo admite números, espacios, +, - y paréntesis' })
  telefonoWhatsapp?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  activo?: boolean;
}
