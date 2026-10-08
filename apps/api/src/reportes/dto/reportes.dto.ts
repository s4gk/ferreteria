import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class RangoFechasDto {
  /** ISO date (inclusive). Por defecto: hace 30 días. */
  @IsOptional()
  @IsString()
  desde?: string;

  /** ISO date (inclusive). Por defecto: hoy. */
  @IsOptional()
  @IsString()
  hasta?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
