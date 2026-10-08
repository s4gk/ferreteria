import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayNotEmpty, IsArray, IsISO8601, IsNumber, IsOptional, IsString, Min } from 'class-validator';

// ── Lotes (RF-INV: trazabilidad por lote y vencimiento) ──

export class CrearLoteDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  /** Código impreso en el empaque. Único por producto. */
  @ApiProperty()
  @IsString()
  codigo!: string;

  @ApiPropertyOptional({ description: 'Fecha de vencimiento (ISO). Sin ella el lote no entra en las alertas.' })
  @IsOptional()
  @IsISO8601()
  fechaVencimiento?: string;
}

export class EntradaLoteDto {
  @ApiProperty()
  @IsString()
  bodegaId!: string;

  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty()
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  costoUnitario?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  motivo?: string;
}

// ── Series (trazabilidad unitaria: garantías y RMA) ──

export class CrearSeriesDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty({ description: 'Bodega donde entran las unidades.' })
  @IsString()
  bodegaId!: string;

  /**
   * Números de serie. Cada uno es UNA unidad física, así que la entrada al
   * kardex es de `numeros.length` unidades en UDM base.
   */
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  numeros!: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  costoUnitario?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  motivo?: string;
}

export class DarDeBajaSerieDto {
  @ApiProperty()
  @IsString()
  motivo!: string;

  @ApiPropertyOptional({ description: 'Bodega de la que sale. Por omisión, donde esté disponible.' })
  @IsOptional()
  @IsString()
  bodegaId?: string;
}
