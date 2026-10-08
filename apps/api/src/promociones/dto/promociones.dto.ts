import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { TipoPromocion } from '@ferreteria/db';

export class CrearPromocionDto {
  @IsString()
  nombre!: string;

  @IsEnum(TipoPromocion)
  tipo!: TipoPromocion;

  /** VOLUMEN/NXM: cantidad mínima (N). */
  @IsOptional()
  @IsNumber()
  cantidadMinima?: number;

  /** NXM: cantidad que se paga (M) de cada N. */
  @IsOptional()
  @IsNumber()
  cantidadPaga?: number;

  /** DESCUENTO/PRONTO_PAGO/VOLUMEN: porcentaje (0-100). */
  @IsOptional()
  @IsNumber()
  porcentaje?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  diasProntoPago?: number;

  @IsString()
  vigenteDesde!: string;

  @IsString()
  vigenteHasta!: string;

  /** IDs de productos a los que aplica (vacío + categorías vacío = TODO). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productoIds?: string[];

  /** IDs de categorías a las que aplica. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categoriaIds?: string[];
}

export class ActualizarPromocionDto {
  @IsOptional()
  @IsBoolean()
  activa?: boolean;
}

export class AplicarItemDto {
  @IsString()
  productoId!: string;

  @IsNumber()
  cantidad!: number;

  @IsNumber()
  precioUnitario!: number;
}

export class AplicarPromocionesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AplicarItemDto)
  items!: AplicarItemDto[];

  /** true = venta de contado (habilita PRONTO_PAGO). */
  @IsOptional()
  @IsBoolean()
  contado?: boolean;
}
