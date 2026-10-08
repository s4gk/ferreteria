import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Datos de la empresa que se pueden editar desde la aplicación.
 *
 * Deliberadamente NO están aquí los campos de DIAN ni los del adaptador
 * contable: el proveedor se elige por variable de entorno y las claves viven
 * cifradas fuera del alcance de la UI. Tampoco los tributarios que todavía no
 * consume nadie (`fletesAlCosto`, `esAutorretenedor`, `municipioPrincipal`,
 * `actividadCiiu`) — una casilla que no cambia nada engaña más que ayudar.
 */
export class ActualizarEmpresaDto {
  @ApiPropertyOptional({ example: 'Ferretería El Tornillo SAS' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  razonSocial?: string;

  @ApiPropertyOptional({ example: '900123456' })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9.\-]{5,20}$/, { message: 'El NIT solo admite números, puntos y guiones' })
  nit?: string;

  @ApiPropertyOptional({ description: 'Dígito de verificación', example: '7' })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9]?$/, { message: 'El dígito de verificación es un solo número' })
  dv?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  direccion?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(60)
  telefono?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  email?: string;

  /**
   * Admite una URL o un `data:` URI. Todavía no hay almacenamiento de archivos,
   * y guardar el logo incrustado evita que montar un cliente dependa de tener
   * un bucket. El tope existe porque esto viaja en cada factura.
   */
  @ApiPropertyOptional({ description: 'URL del logo o data: URI (máx. ~200 KB)' })
  @IsOptional()
  @IsString()
  @MaxLength(300000, { message: 'El logo pesa demasiado: usa una imagen de menos de 200 KB' })
  logoUrl?: string;

  @ApiPropertyOptional({ description: 'Paso de redondeo del efectivo en pesos (0 = sin redondeo)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  redondeoCop?: number;

  @ApiPropertyOptional({ description: 'Leer etiquetas de balanza con peso embebido (EAN-13 tipo 2)' })
  @IsOptional()
  @IsBoolean()
  basculaActiva?: boolean;

  @ApiPropertyOptional({ description: 'Prefijo que marca una etiqueta de balanza', example: '20' })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{1,3}$/, { message: 'El prefijo de báscula son 1 a 3 dígitos' })
  basculaPrefijo?: string;

  @ApiPropertyOptional({ description: 'Divisor del peso embebido (1000 = gramos a kg)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  basculaDivisorPeso?: number;
}
