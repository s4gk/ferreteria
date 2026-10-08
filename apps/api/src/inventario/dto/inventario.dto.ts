import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsInt,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class ActualizarProductoDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  nombre?: string;

  @ApiPropertyOptional({ description: "Id de categoría; '' o vacío la quita" })
  @IsOptional()
  @IsString()
  categoriaId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  codigoBarras?: string;

  @ApiPropertyOptional({ description: 'Precio de venta base (sin IVA), por UDM base' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  precioVenta?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  stockMinimo?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  activo?: boolean;

  @ApiPropertyOptional({ description: 'Producto a granel (se vende por peso/báscula)' })
  @IsOptional()
  @IsBoolean()
  pesable?: boolean;

  @ApiPropertyOptional({ description: 'Trazabilidad por lote (vencimiento, origen del empaque)' })
  @IsOptional()
  @IsBoolean()
  manejaLote?: boolean;

  @ApiPropertyOptional({ description: 'Trazabilidad unitaria por número de serie (garantías)' })
  @IsOptional()
  @IsBoolean()
  manejaSerie?: boolean;

  @ApiPropertyOptional({
    description: 'Servicio (mano de obra, instalación, domicilio): se factura pero no tiene existencias',
  })
  @IsOptional()
  @IsBoolean()
  esServicio?: boolean;
}

export class AgregarCodigoBarrasDto {
  @ApiProperty({ description: 'Código de barras (EAN/UPC o PLU de balanza)' })
  @IsString()
  codigo!: string;

  @ApiPropertyOptional({ description: 'UDM/presentación asociada al código (opcional)' })
  @IsOptional()
  @IsString()
  udmId?: string;
}

export class AgregarUdmDto {
  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty({ description: 'Cantidad en UDM base por 1 de esta UDM (ej. caja = 12)' })
  @IsNumber()
  @Min(0.000001)
  factor!: number;
}

export class PrecioItemDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty()
  @IsString()
  udmId!: string;
}

export class ResolverPreciosDto {
  @ApiPropertyOptional({ description: 'Lista de precios del cliente; omitir usa la lista por defecto' })
  @IsOptional()
  @IsString()
  listaId?: string;

  @ApiProperty({ type: [PrecioItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PrecioItemDto)
  items!: PrecioItemDto[];
}

export class ProductoUdmDto {
  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty({ description: 'Cantidad en UDM base por 1 de esta UDM' })
  @IsNumber()
  @Min(0)
  factor!: number;

  @ApiProperty()
  @IsBoolean()
  esBase!: boolean;
}

export class CrearProductoDto {
  @ApiProperty()
  @IsString()
  sku!: string;

  @ApiProperty()
  @IsString()
  nombre!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  descripcion?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  codigoBarras?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  categoriaId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  manejaLote?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  manejaSerie?: boolean;

  @ApiPropertyOptional({ description: 'Servicio: se factura pero no tiene existencias' })
  @IsOptional()
  @IsBoolean()
  esServicio?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  stockMinimo?: number;

  @ApiPropertyOptional({ description: 'Precio de venta de mostrador (sin IVA)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  precioVenta?: number;

  @ApiProperty({ type: [ProductoUdmDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ProductoUdmDto)
  udms!: ProductoUdmDto[];

  /** Stock inicial opcional: si se envía > 0 se registra una ENTRADA en el kardex. */
  @ApiPropertyOptional({ description: 'Cantidad inicial (en UDM base) a cargar al crear' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  stockInicial?: number;

  @ApiPropertyOptional({ description: 'Bodega donde cargar el stock inicial' })
  @IsOptional()
  @IsString()
  bodegaInicialId?: string;

  @ApiPropertyOptional({ description: 'Costo unitario del stock inicial (para el costo promedio)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  costoInicial?: number;
}

export class CrearBodegaDto {
  @ApiProperty()
  @IsString()
  codigo!: string;

  @ApiProperty()
  @IsString()
  nombre!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  direccion?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  ciudad?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  esPrincipal?: boolean;
}

export class CrearCategoriaDto {
  @ApiProperty()
  @IsString()
  nombre!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  padreId?: string;
}

export class CrearUdmDto {
  @ApiProperty({ description: 'Código corto único: UND, CAJA, KG, MT…' })
  @IsString()
  codigo!: string;

  @ApiProperty()
  @IsString()
  nombre!: string;
}

export class TrasladoLineaDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty()
  @IsNumber()
  @Min(0)
  cantidad!: number;
}

export class TrasladoDto {
  @ApiProperty()
  @IsString()
  bodegaOrigenId!: string;

  @ApiProperty()
  @IsString()
  bodegaDestinoId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  nota?: string;

  @ApiProperty({ type: [TrasladoLineaDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TrasladoLineaDto)
  lineas!: TrasladoLineaDto[];
}

export class AjusteDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty()
  @IsString()
  bodegaId!: string;

  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty()
  @IsNumber()
  @Min(0)
  cantidad!: number;

  @ApiProperty({ enum: ['POSITIVO', 'NEGATIVO'] })
  @IsIn(['POSITIVO', 'NEGATIVO'])
  signo!: 'POSITIVO' | 'NEGATIVO';

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  costoUnitario?: number;

  @ApiProperty()
  @IsString()
  motivo!: string;
}

// ── Toma física (RF-INV-09) ──

export class CrearTomaDto {
  @IsString()
  bodegaId!: string;

  /** Acota la planilla a una categoría (opcional; vacío = toda la bodega). */
  @IsOptional()
  @IsString()
  categoriaId?: string;

  @IsOptional()
  @IsString()
  nota?: string;
}

export class ContarLineaDto {
  @IsString()
  productoId!: string;

  @IsNumber()
  @Min(0)
  cantidadContada!: number;
}

export class ContarTomaDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ContarLineaDto)
  lineas!: ContarLineaDto[];
}

// ── Mermas / averías (RF-INV-10) ──

export class MermaLineaDto {
  @IsString()
  productoId!: string;

  @IsString()
  udmId!: string;

  @IsNumber()
  @Min(0.0001)
  cantidad!: number;
}

export class CrearMermaDto {
  @IsString()
  bodegaId!: string;

  @IsIn(['ROTURA', 'VENCIMIENTO', 'HURTO', 'DETERIORO', 'OTRO'])
  causal!: 'ROTURA' | 'VENCIMIENTO' | 'HURTO' | 'DETERIORO' | 'OTRO';

  @IsOptional()
  @IsString()
  nota?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MermaLineaDto)
  lineas!: MermaLineaDto[];
}

// ── Cargue masivo del catálogo (RF-INV-01) ──

/**
 * Una fila del archivo. Todo llega ya normalizado desde el front (los números
 * colombianos "1.234,56" se convierten allá, junto al resto del parseo del CSV).
 */
export class FilaImportacionDto {
  @IsString()
  sku!: string;

  @IsOptional()
  @IsString()
  nombre?: string;

  /** Nombre de la categoría. Si no existe se crea. */
  @IsOptional()
  @IsString()
  categoria?: string;

  /** Código de la unidad base (UND, CAJA, KG, MT). Debe existir. */
  @IsOptional()
  @IsString()
  udm?: string;

  @IsOptional()
  @IsString()
  codigoBarras?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  precioVenta?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  costo?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  stockInicial?: number;

  /** Código de la bodega del stock inicial. */
  @IsOptional()
  @IsString()
  bodega?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  stockMinimo?: number;

  @IsOptional()
  @IsIn(['GRAVADO_19', 'GRAVADO_5', 'EXENTO', 'EXCLUIDO'])
  iva?: 'GRAVADO_19' | 'GRAVADO_5' | 'EXENTO' | 'EXCLUIDO';
}

export class ImportarProductosDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FilaImportacionDto)
  filas!: FilaImportacionDto[];

  /**
   * `false` (por defecto) solo valida y devuelve el informe: es la previa que
   * ve el usuario antes de tocar nada.
   */
  @IsOptional()
  @IsBoolean()
  confirmar?: boolean;
}

// ── Ajuste masivo de precios ──

export class AjusteMasivoPreciosDto {
  /**
   * `porcentaje` sube o baja el precio actual; `margen` lo recalcula desde el
   * costo promedio del kardex. Lo segundo es lo que se usa cuando un proveedor
   * sube lista: el costo ya subió solo y hay que devolverle el margen.
   */
  @ApiProperty({ enum: ['porcentaje', 'margen'] })
  @IsIn(['porcentaje', 'margen'])
  modo!: 'porcentaje' | 'margen';

  @ApiProperty({ description: 'Porcentaje a aplicar (8 = +8%; -5 = rebaja del 5%)' })
  @IsNumber()
  @Min(-90)
  @Max(1000)
  valor!: number;

  @ApiPropertyOptional({ description: 'Limitar a una categoría' })
  @IsOptional()
  @IsString()
  categoriaId?: string;

  @ApiPropertyOptional({ description: 'Limitar a los productos cuyo SKU o nombre contenga esto' })
  @IsOptional()
  @IsString()
  texto?: string;

  @ApiPropertyOptional({ description: 'Dejar el precio en múltiplos de este valor (0 = sin redondear)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  redondearA?: number;

  @ApiPropertyOptional({ description: 'false (por defecto) solo simula y devuelve la previa' })
  @IsOptional()
  @IsBoolean()
  confirmar?: boolean;
}

/** Una pieza de un kit (RF-INV-04). La cantidad va en la UDM base del componente. */
export class ComponenteKitDto {
  @ApiProperty({ description: 'Producto que se consume al vender el kit' })
  @IsString()
  productoComponenteId!: string;

  @ApiProperty({ description: 'Cuántas unidades (UDM base) consume UN kit', example: 2 })
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;
}

export class DefinirKitDto {
  @ApiProperty({ type: [ComponenteKitDto], description: 'Lista completa: reemplaza la anterior' })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ComponenteKitDto)
  componentes!: ComponenteKitDto[];
}
