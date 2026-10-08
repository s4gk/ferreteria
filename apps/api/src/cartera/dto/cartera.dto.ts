import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

/** Aplicación explícita de un abono a una cuenta por cobrar concreta. */
export class AbonoCxcDto {
  @ApiProperty({ description: 'Cuenta por cobrar a la que se aplica el abono' })
  @IsString()
  cxcId!: string;

  @ApiProperty({ description: 'Monto aplicado a esa cuenta' })
  @IsNumber()
  @Min(0.01)
  monto!: number;
}

/**
 * Recibo de caja: el cliente paga cartera. Dos modos:
 *  - dirigido: se envía `abonos` (a qué facturas se imputa cada peso);
 *  - automático: se envía solo `monto` y se imputa FIFO por vencimiento más antiguo.
 */
export class CrearReciboDto {
  @ApiProperty()
  @IsString()
  terceroId!: string;

  @ApiProperty({ enum: ['EFECTIVO', 'TRANSFERENCIA', 'DATAFONO', 'CHEQUE', 'OTRO'] })
  @IsIn(['EFECTIVO', 'TRANSFERENCIA', 'DATAFONO', 'CHEQUE', 'OTRO'])
  metodo!: 'EFECTIVO' | 'TRANSFERENCIA' | 'DATAFONO' | 'CHEQUE' | 'OTRO';

  @ApiPropertyOptional({ description: 'Nº de consignación, voucher o cheque' })
  @IsOptional()
  @IsString()
  referencia?: string;

  @ApiPropertyOptional({
    description: 'Total recibido. Obligatorio si no se envía `abonos`; se imputa FIFO.',
  })
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  monto?: number;

  @ApiPropertyOptional({ type: [AbonoCxcDto], description: 'Imputación dirigida por factura' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AbonoCxcDto)
  abonos?: AbonoCxcDto[];
}
