import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Tipos que se pueden parametrizar desde la UI. La AUTORRETENCIÓN queda fuera a
 * propósito: la practica la empresa sobre sí misma y no baja lo que el cliente
 * paga, así que crearla aquí solo serviría para descuadrar la cartera.
 */
export const TIPOS_RETENCION = ['RETEFUENTE', 'RETEIVA', 'RETEICA'] as const;
export type TipoRetencionEditable = (typeof TIPOS_RETENCION)[number];

export class GuardarConceptoRetencionDto {
  @ApiProperty({ enum: TIPOS_RETENCION, example: 'RETEFUENTE' })
  @IsIn(TIPOS_RETENCION as unknown as string[])
  tipo!: TipoRetencionEditable;

  @ApiProperty({ example: 'Retefuente compras generales (declarante)' })
  @IsString()
  @MaxLength(120)
  nombre!: string;

  @ApiPropertyOptional({ description: 'Código del concepto ante la DIAN', example: '365' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  codigoDian?: string;

  /**
   * En PORCENTAJE, no en fracción. La base de datos guarda 0,025 pero al
   * contador se le pregunta «2,5 %»: pedir la fracción en la pantalla es la
   * forma más fácil de que alguien escriba 2.5 y retenga el 250 %.
   */
  @ApiProperty({ description: 'Tarifa en porcentaje (2.5 = 2,5 %)', example: 2.5 })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.0001)
  @Max(100)
  tarifaPorcentaje!: number;

  @ApiPropertyOptional({ description: 'Base mínima en UVT (0 = sin mínimo)', example: 27 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100000)
  baseUvt?: number;

  @ApiPropertyOptional({ example: '236540' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  cuentaPuc?: string;

  @ApiPropertyOptional({ description: 'Un concepto inactivo no se aplica a ninguna venta' })
  @IsOptional()
  @IsBoolean()
  activo?: boolean;
}

export class GuardarUvtDto {
  @ApiProperty({ example: 2026 })
  @IsInt()
  @Min(2000)
  @Max(2100)
  anio!: number;

  @ApiProperty({ description: 'Valor del UVT en pesos', example: 49799 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  valor!: number;
}
