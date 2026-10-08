import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ConsultarAuditoriaDto {
  @IsOptional()
  @IsString()
  entidad?: string;

  @IsOptional()
  @IsString()
  entidadId?: string;

  @IsOptional()
  @IsString()
  usuarioId?: string;

  @IsOptional()
  @IsString()
  accion?: string;

  /** ISO date (inclusive) desde la cual filtrar. */
  @IsOptional()
  @IsString()
  desde?: string;

  /** ISO date (inclusive) hasta la cual filtrar. */
  @IsOptional()
  @IsString()
  hasta?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
