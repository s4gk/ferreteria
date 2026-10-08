import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class LineaCotizacionDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty()
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;

  @ApiPropertyOptional({ description: 'Si se omite se usa el precio de venta del producto' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  precioUnitario?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  descuento?: number;
}

export class CrearCotizacionDto {
  @ApiPropertyOptional({ description: 'Cliente registrado; opcional' })
  @IsOptional()
  @IsString()
  terceroId?: string;

  @ApiPropertyOptional({ description: 'Días de validez (default 15)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  diasValidez?: number;

  @ApiProperty({ type: [LineaCotizacionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineaCotizacionDto)
  lineas!: LineaCotizacionDto[];
}

export class AmpliarValidezDto {
  @ApiProperty({ description: 'Días de validez contados desde hoy', minimum: 1, maximum: 180 })
  @IsInt()
  @Min(1)
  @Max(180)
  dias!: number;
}

export class EnviarCotizacionDto {
  @ApiProperty({ enum: ['email', 'whatsapp'] })
  @IsIn(['email', 'whatsapp'])
  canal!: 'email' | 'whatsapp';

  @ApiPropertyOptional({ description: 'Destino explícito; si se omite se usa el del cliente' })
  @IsOptional()
  @IsString()
  destino?: string;
}
