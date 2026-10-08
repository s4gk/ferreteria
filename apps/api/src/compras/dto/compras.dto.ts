import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { MetodoPago } from '@ferreteria/db';

// ── Crear orden de compra ──

export class LineaOrdenCompraDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty({ description: 'Cantidad en la UDM indicada' })
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;

  @ApiProperty({ description: 'Costo unitario de compra en la UDM indicada' })
  @IsNumber()
  @Min(0)
  costoUnitario!: number;
}

export class CrearOrdenCompraDto {
  @ApiProperty()
  @IsString()
  proveedorId!: string;

  @ApiProperty({ description: 'Bodega destino de la mercancía' })
  @IsString()
  bodegaId!: string;

  @ApiProperty({ type: [LineaOrdenCompraDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineaOrdenCompraDto)
  lineas!: LineaOrdenCompraDto[];
}

// ── Recepción (parcial / backorder) ──

export class LoteRecepcionDto {
  @ApiProperty({ description: 'Código de lote impreso por el fabricante' })
  @IsString()
  codigo!: string;

  @ApiPropertyOptional({ description: 'Fecha de vencimiento (ISO). Opcional: no todo lote vence.' })
  @IsOptional()
  @IsDateString()
  fechaVencimiento?: string;
}

export class LineaRecepcionDto {
  @ApiProperty({ description: 'Línea de la orden que se está recibiendo' })
  @IsString()
  ordenCompraLineaId!: string;

  @ApiProperty({ description: 'Cantidad recibida ahora, en la UDM de la orden' })
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;

  @ApiPropertyOptional({ description: 'Lote ya existente al que entra la mercancía' })
  @IsOptional()
  @IsString()
  loteId?: string;

  @ApiPropertyOptional({
    type: LoteRecepcionDto,
    description: 'Lote nuevo que llega con esta entrega (se crea si no existe)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => LoteRecepcionDto)
  lote?: LoteRecepcionDto;

  @ApiPropertyOptional({
    description:
      'Números de serie recibidos. Obligatorio si el producto maneja series; ' +
      'deben ser tantos como unidades base recibidas.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  serieNumeros?: string[];
}

export class RecibirDto {
  @ApiProperty({ type: [LineaRecepcionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineaRecepcionDto)
  lineas!: LineaRecepcionDto[];

  @ApiPropertyOptional({ description: 'Flete de la entrega; se prorratea al costo si aplica' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  flete?: number;

  @ApiPropertyOptional({ description: 'Descuento del proveedor en esta entrega' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  descuento?: number;

  @ApiPropertyOptional({ description: 'Genera cuenta por pagar por el valor recibido (compra a crédito)' })
  @IsOptional()
  @IsIn([true, false])
  generarCxP?: boolean;

  @ApiPropertyOptional({ description: 'Días de plazo de la CxP (default 30)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  diasCredito?: number;
}

// ── Devolución a proveedor (nota débito) ──

export class LineaDevolucionProveedorDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty({ description: 'Cantidad a devolver en UDM base' })
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;

  @ApiPropertyOptional({ description: 'Costo unitario; si se omite usa el costo promedio actual' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  costoUnitario?: number;
}

export class CrearDevolucionProveedorDto {
  @ApiProperty()
  @IsString()
  proveedorId!: string;

  @ApiProperty({ description: 'Bodega desde la que sale la mercancía' })
  @IsString()
  bodegaId!: string;

  @ApiPropertyOptional({ description: 'Orden de compra relacionada' })
  @IsOptional()
  @IsString()
  ordenCompraId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  motivo?: string;

  @ApiProperty({ type: [LineaDevolucionProveedorDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineaDevolucionProveedorDto)
  lineas!: LineaDevolucionProveedorDto[];
}

// ── Pago a proveedor ──

export class PagarCxpDto {
  @ApiProperty()
  @IsNumber()
  @Min(0.01)
  monto!: number;

  @ApiProperty({ enum: MetodoPago })
  @IsString()
  metodo!: MetodoPago;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  referencia?: string;
}
