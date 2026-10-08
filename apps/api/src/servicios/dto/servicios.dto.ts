import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EstadoGarantia, EstadoOrdenServicio } from '@ferreteria/db';
import { IsArray, IsEnum, IsNumber, IsOptional, IsString, Min } from 'class-validator';

export class CrearOrdenServicioDto {
  @ApiProperty({ description: 'Cliente que trae el equipo' })
  @IsString()
  terceroId!: string;

  @ApiPropertyOptional({ description: 'Qué entró al taller. Ej: "Taladro Bosch GSB 550, sin estuche"' })
  @IsOptional()
  @IsString()
  equipo?: string;

  @ApiPropertyOptional({ description: 'La falla tal como la reporta el cliente' })
  @IsOptional()
  @IsString()
  problemaReportado?: string;

  @ApiPropertyOptional({ description: 'Empleado que atiende la reparación' })
  @IsOptional()
  @IsString()
  tecnicoId?: string;

  @ApiPropertyOptional({
    description:
      'Serie del equipo, si lo vendimos nosotros. Abre la garantía y liga la orden ' +
      'con la trazabilidad de esa unidad.',
  })
  @IsOptional()
  @IsString()
  serieId?: string;
}

export class ActualizarOrdenServicioDto {
  @ApiPropertyOptional({ enum: EstadoOrdenServicio })
  @IsOptional()
  @IsEnum(EstadoOrdenServicio)
  estado?: EstadoOrdenServicio;

  @ApiPropertyOptional({ description: 'Hallazgo del técnico tras revisar' })
  @IsOptional()
  @IsString()
  diagnostico?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  tecnicoId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  equipo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  problemaReportado?: string;
}

export class AgregarMaterialDto {
  @ApiProperty()
  @IsString()
  productoId!: string;

  @ApiProperty({ description: 'Bodega de la que sale el repuesto' })
  @IsString()
  bodegaId!: string;

  @ApiProperty()
  @IsString()
  udmId!: string;

  @ApiProperty()
  @IsNumber()
  @Min(0.0001)
  cantidad!: number;

  @ApiPropertyOptional({
    description:
      'Lote del que sale el repuesto. Si el producto maneja lotes y no se indica, se toma el que vence primero (FEFO).',
  })
  @IsOptional()
  @IsString()
  loteId?: string;

  @ApiPropertyOptional({
    description: 'Series entregadas, obligatorio en productos con trazabilidad unitaria.',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  serieIds?: string[];
}

export class AgregarManoObraDto {
  @ApiProperty()
  @IsString()
  descripcion!: string;

  @ApiProperty()
  @IsNumber()
  @Min(0.01)
  horas!: number;

  @ApiProperty({ description: 'Tarifa por hora que se le cobra al cliente' })
  @IsNumber()
  @Min(0)
  valorHora!: number;
}

export class AnularOrdenDto {
  @ApiProperty()
  @IsString()
  motivo!: string;
}

export class CrearGarantiaDto {
  @ApiPropertyOptional({ description: 'Serie del equipo en garantía' })
  @IsOptional()
  @IsString()
  serieId?: string;

  @ApiPropertyOptional({ description: 'Orden de servicio asociada (1 a 1)' })
  @IsOptional()
  @IsString()
  ordenServicioId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  descripcion?: string;
}

export class ActualizarGarantiaDto {
  @ApiPropertyOptional({ enum: EstadoGarantia })
  @IsOptional()
  @IsEnum(EstadoGarantia)
  estado?: EstadoGarantia;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  descripcion?: string;
}
