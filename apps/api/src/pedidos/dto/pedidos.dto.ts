import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsNumber, IsString, Min, ValidateNested } from 'class-validator';

export class LineaPedidoDto {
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
}

export class CrearPedidoDto {
  @ApiProperty({ description: 'Cliente que hace el encargo (obligatorio)' })
  @IsString()
  terceroId!: string;

  @ApiProperty({ type: [LineaPedidoDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => LineaPedidoDto)
  lineas!: LineaPedidoDto[];
}
