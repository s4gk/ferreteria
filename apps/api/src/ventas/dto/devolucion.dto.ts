import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';

export class LineaDevolucionDto {
  @ApiProperty({ description: 'ID de la línea de la factura a devolver' })
  @IsString()
  facturaLineaId!: string;

  @ApiProperty({ description: 'Cantidad a devolver, en la MISMA UDM en que se vendió' })
  @IsNumber()
  @Min(0)
  cantidad!: number;

  @ApiPropertyOptional({
    description:
      'Series que trae de vuelta el cliente. Obligatorio si el producto maneja serie; ' +
      'deben ser tantas como unidades se devuelven y haber salido en esta misma factura.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  serieIds?: string[];

  @ApiPropertyOptional({
    description:
      'Lote al que se reingresa. Solo hace falta si la factura despachó ese producto ' +
      'desde varios lotes; normalmente se deduce de la venta.',
  })
  @IsOptional()
  @IsString()
  loteId?: string;
}

export class CrearDevolucionDto {
  @ApiProperty()
  @IsString()
  facturaId!: string;

  @ApiPropertyOptional({ description: 'Motivo/causal de la devolución' })
  @IsOptional()
  @IsString()
  motivo?: string;

  /**
   * Cómo se le devuelve la plata al cliente. El monto NO se digita: es la parte
   * de la devolución que el cliente ya había pagado (total − lo que se abona a
   * su cartera). `NINGUNO` = todo se cruzó contra la cartera, no sale dinero.
   */
  @ApiPropertyOptional({
    enum: ['EFECTIVO', 'TRANSFERENCIA', 'DATAFONO', 'NINGUNO'],
    description: 'Medio del reembolso. EFECTIVO exige turno de caja abierto y afecta el arqueo.',
  })
  @IsOptional()
  @IsIn(['EFECTIVO', 'TRANSFERENCIA', 'DATAFONO', 'NINGUNO'])
  metodoReembolso?: 'EFECTIVO' | 'TRANSFERENCIA' | 'DATAFONO' | 'NINGUNO';

  @ApiProperty({ type: [LineaDevolucionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineaDevolucionDto)
  lineas!: LineaDevolucionDto[];
}
