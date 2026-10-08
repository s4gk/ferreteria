import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

const METODOS = ['EFECTIVO', 'TRANSFERENCIA', 'DATAFONO', 'CREDITO', 'CHEQUE', 'OTRO'] as const;

export class LineaVentaDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty({ description: 'UDM en la que se vende (se convierte a UDM base para el kardex)' })
  @IsString()
  udmId!: string;

  @ApiProperty({ description: 'Cantidad en la UDM seleccionada (fraccional para granel)' })
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;

  @ApiPropertyOptional({
    description: 'Precio unitario. Si se omite, se resuelve de la lista de precios del cliente.',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  precioUnitario?: number;

  @ApiPropertyOptional({ description: 'Descuento por línea (valor absoluto)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  descuento?: number;

  @ApiPropertyOptional({
    description:
      'Lote del que se despacha. Obligatorio si el producto maneja lote; ' +
      'si se omite, se asigna automáticamente por FEFO (vence primero, sale primero).',
  })
  @IsOptional()
  @IsString()
  loteId?: string;

  @ApiPropertyOptional({
    description:
      'Números de serie que se entregan. Obligatorio si el producto maneja serie; ' +
      'la cantidad de series debe coincidir con la cantidad vendida.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  serieIds?: string[];
}

export class PagoVentaDto {
  @ApiProperty({ enum: METODOS })
  @IsIn(METODOS as unknown as string[])
  metodo!: (typeof METODOS)[number];

  @ApiProperty()
  @IsNumber()
  @Min(0)
  monto!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  referencia?: string;
}

export class AnularFacturaDto {
  @ApiProperty({ description: 'Motivo de la anulación (queda en auditoría y en el kardex)' })
  @IsString()
  motivo!: string;
}

export class EnviarFacturaDto {
  @ApiProperty({ enum: ['email', 'whatsapp'] })
  @IsIn(['email', 'whatsapp'])
  canal!: 'email' | 'whatsapp';

  @ApiPropertyOptional({ description: 'Destino explícito; si se omite se usa el del cliente' })
  @IsOptional()
  @IsString()
  destino?: string;
}

const TIPOS_DOC = ['CC', 'NIT', 'CE', 'PASAPORTE', 'TI', 'NUIP'] as const;

export class AdquirenteOcasionalDto {
  @ApiProperty({ enum: TIPOS_DOC })
  @IsIn(TIPOS_DOC as unknown as string[])
  tipoDocumento!: (typeof TIPOS_DOC)[number];

  @ApiProperty()
  @IsString()
  documento!: string;

  @ApiProperty()
  @IsString()
  nombre!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  email?: string;
}

export class CrearVentaDto {
  @ApiProperty()
  @IsString()
  bodegaId!: string;

  @ApiPropertyOptional({ description: 'Cliente registrado; si se omite es consumidor final u ocasional' })
  @IsOptional()
  @IsString()
  terceroId?: string;

  @ApiPropertyOptional({
    type: AdquirenteOcasionalDto,
    description: 'Cliente NO registrado que pide factura a su nombre (no crea tercero)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdquirenteOcasionalDto)
  adquirenteOcasional?: AdquirenteOcasionalDto;

  @ApiPropertyOptional({ description: 'Turno de caja abierto al que se asocia la venta' })
  @IsOptional()
  @IsString()
  turnoCajaId?: string;

  @ApiPropertyOptional({ description: 'Cotización de la que proviene la venta (se marca CONVERTIDA)' })
  @IsOptional()
  @IsString()
  cotizacionId?: string;

  @ApiPropertyOptional({ description: 'Pedido/encargo que se entrega con esta venta (se marca COMPLETADO)' })
  @IsOptional()
  @IsString()
  pedidoId?: string;

  @ApiPropertyOptional({
    description:
      'Orden de servicio (taller) que se cobra con esta venta. Los repuestos que ya ' +
      'salieron del inventario en la reparación NO se vuelven a descontar.',
  })
  @IsOptional()
  @IsString()
  ordenServicioId?: string;

  @ApiProperty({ type: [LineaVentaDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineaVentaDto)
  lineas!: LineaVentaDto[];

  @ApiPropertyOptional({ type: [PagoVentaDto], description: 'Pagos múltiples (RF-POS-04)' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PagoVentaDto)
  pagos?: PagoVentaDto[];

  @ApiPropertyOptional({
    description: 'Venta a crédito: el saldo no pagado genera cuenta por cobrar (RF-CLI-02)',
  })
  @IsOptional()
  @IsBoolean()
  esCredito?: boolean;

  @ApiPropertyOptional({ description: 'Días de plazo para el crédito (default 30)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  diasCredito?: number;

  @ApiPropertyOptional({
    description: 'Forzar emisión en contingencia (RF-POS-07) si el cajero ya sabe que DIAN está caída',
  })
  @IsOptional()
  @IsBoolean()
  esContingencia?: boolean;
}
