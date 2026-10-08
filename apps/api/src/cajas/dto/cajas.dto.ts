import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNumber, IsOptional, IsString, Min } from 'class-validator';

export class CrearCajaDto {
  @ApiProperty()
  @IsString()
  nombre!: string;

  @ApiProperty({ description: 'Bodega/sede a la que pertenece la caja' })
  @IsString()
  bodegaId!: string;

  @ApiPropertyOptional({ description: 'Base de efectivo de apertura (la define administración)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  fondoBase?: number;
}

export class ActualizarCajaDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  nombre?: string;

  @ApiPropertyOptional({ description: 'Base de efectivo de apertura (control interno: solo administración)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  fondoBase?: number;

  @ApiPropertyOptional({ description: 'Mover la caja a otra sede/bodega' })
  @IsOptional()
  @IsString()
  bodegaId?: string;

  /**
   * Una caja NO se borra: se desactiva. Los turnos, arqueos y facturas
   * históricos siguen apuntando a ella, y borrarla dejaría el historial sin
   * dueño. Desactivada, deja de ofrecerse en la apertura y se puede reactivar.
   */
  @ApiPropertyOptional({ description: 'false = dar de baja la caja (el historial se conserva)' })
  @IsOptional()
  @IsBoolean()
  activa?: boolean;
}

export class AbrirTurnoDto {
  @ApiProperty({ description: 'Caja a abrir. El fondo inicial se toma de la base configurada en la caja.' })
  @IsString()
  cajaId!: string;
}

export class CerrarTurnoDto {
  @ApiProperty({ description: 'Efectivo contado en el arqueo ciego (sin ver el teórico)' })
  @IsNumber()
  @Min(0)
  totalContado!: number;
}

/**
 * Retiro de efectivo del cajón durante el turno (consignación, gasto, traslado).
 * Sin esto cada retiro real aparecía como faltante de la cajera en el arqueo.
 */
export class CrearSangriaDto {
  @ApiProperty({ description: 'Monto retirado del cajón' })
  @IsNumber()
  @Min(1)
  monto!: number;

  @ApiProperty({ description: 'Categoría del retiro', example: 'Consignación banco' })
  @IsString()
  categoria!: string;

  @ApiProperty({ description: 'Justificación / soporte del retiro' })
  @IsString()
  justificacion!: string;
}
