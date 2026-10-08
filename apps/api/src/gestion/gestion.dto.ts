import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class CrearTerceroDto {
  @ApiProperty() @IsString() tipoDocumento!: string;
  @ApiProperty() @IsString() documento!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() dv?: string;
  @ApiProperty() @IsString() nombre!: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() esCliente?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() esProveedor?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() telefono?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() direccion?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() ciudad?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() responsableIva?: boolean;
  /**
   * Comprador que nos practica retenciones al pagarnos (empresas, entidades,
   * grandes contribuyentes). Es lo que enciende el cálculo de RETEFUENTE /
   * RETEIVA / RETEICA en la venta; sin la marca la factura se cobra completa.
   */
  @ApiPropertyOptional({ description: 'El cliente nos practica retenciones' })
  @IsOptional() @IsBoolean() agenteRetenedor?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsNumber() limiteCredito?: number;
}

/**
 * Edición de un tercero ya creado. Documento y tipo de documento NO se tocan:
 * son la identidad con la que están firmadas sus facturas.
 */
export class ActualizarTerceroDto {
  @ApiPropertyOptional() @IsOptional() @IsString() nombre?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() dv?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() esCliente?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() esProveedor?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() telefono?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() direccion?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() ciudad?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() responsableIva?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() agenteRetenedor?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) limiteCredito?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() bloqueado?: boolean;
}

export class CrearEmpleadoDto {
  @ApiProperty() @IsString() documento!: string;
  @ApiProperty() @IsString() nombre!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() cargo?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() telefono?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() email?: string;
}

/** Alta de una resolución de numeración autorizada por la DIAN. */
export class CrearResolucionDto {
  @ApiProperty({ enum: ['FACTURA_VENTA', 'NOTA_CREDITO', 'NOTA_DEBITO', 'DOCUMENTO_SOPORTE'] })
  @IsIn(['FACTURA_VENTA', 'NOTA_CREDITO', 'NOTA_DEBITO', 'DOCUMENTO_SOPORTE'])
  tipoDocumento!: string;

  @ApiProperty({ example: 'FE' }) @IsString() prefijo!: string;
  @ApiProperty({ example: '18764000001234' }) @IsString() resolucionDian!: string;
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) numeroInicial!: number;
  @ApiProperty({ example: 5000 }) @IsInt() @Min(1) numeroFinal!: number;
  /** Desde qué número seguir (por si se migra desde otro sistema). */
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) numeroActual?: number;
  @ApiProperty({ example: '2026-01-01' }) @IsDateString() vigenteDesde!: string;
  @ApiProperty({ example: '2027-01-01' }) @IsDateString() vigenteHasta!: string;
  @ApiPropertyOptional({ description: 'Punto de venta / sede' })
  @IsOptional() @IsString() puntoVenta?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() esContingencia?: boolean;
}

export class ActualizarResolucionDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() activa?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsDateString() vigenteHasta?: string;
}
