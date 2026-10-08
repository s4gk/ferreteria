import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

/** Los tres orígenes internos que pueden cruzarse contra el extracto. */
export const TIPOS_INTERNOS = ['PAGO_VENTA', 'RECIBO_CAJA', 'PAGO_PROVEEDOR'] as const;
export type TipoInterno = (typeof TIPOS_INTERNOS)[number];

export class LineaExtractoDto {
  @ApiProperty({ description: 'Fecha del movimiento en el banco (ISO)' })
  @IsISO8601()
  fecha!: string;

  @ApiProperty()
  @IsString()
  descripcion!: string;

  @ApiProperty({ description: 'Positivo = entró plata; negativo = salió' })
  @IsNumber()
  monto!: number;

  @ApiPropertyOptional({ description: 'Nº de comprobante/transacción del banco' })
  @IsOptional()
  @IsString()
  referencia?: string;
}

export class CargarExtractoDto {
  @ApiProperty({ type: [LineaExtractoDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => LineaExtractoDto)
  movimientos!: LineaExtractoDto[];
}

export class ConciliarDto {
  @ApiProperty({ enum: TIPOS_INTERNOS })
  @IsIn(TIPOS_INTERNOS as unknown as string[])
  refTipo!: TipoInterno;

  @ApiProperty({ description: 'Id del pago/recibo interno que corresponde a este movimiento' })
  @IsString()
  refId!: string;
}
