import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ActualizarEmpresaDto } from './dto/configuracion.dto';

/**
 * Campos que salen de la API. Se listan a mano en vez de devolver la fila
 * entera porque `configuracion_empresa` guarda también las claves del
 * proveedor DIAN y del adaptador contable (`fe_pt_api_key_enc`,
 * `contable_api_key_enc`): un `findFirst()` sin `select` las publicaría.
 */
const CAMPOS = {
  id: true,
  razonSocial: true,
  nit: true,
  dv: true,
  direccion: true,
  telefono: true,
  email: true,
  logoUrl: true,
  redondeoCop: true,
  basculaActiva: true,
  basculaPrefijo: true,
  basculaDivisorPeso: true,
  actualizadoEn: true,
} as const;

@Injectable()
export class ConfiguracionService {
  constructor(private readonly prisma: PrismaService) {}

  /** Datos de la empresa, o `null` si el sistema todavía no se ha configurado. */
  async empresa() {
    return this.prisma.configuracionEmpresa.findFirst({ select: CAMPOS });
  }

  /**
   * Guarda los datos de la empresa. Es un singleton: si todavía no hay fila la
   * crea (y entonces razón social y NIT son obligatorios, porque sin eso la
   * representación gráfica de la factura sale sin emisor).
   */
  async guardarEmpresa(dto: ActualizarEmpresaDto) {
    const actual = await this.prisma.configuracionEmpresa.findFirst({ select: { id: true } });

    if (!actual) {
      if (!dto.razonSocial?.trim() || !dto.nit?.trim()) {
        throw new BadRequestException(
          'Para configurar la empresa por primera vez hacen falta la razón social y el NIT',
        );
      }
      return this.prisma.configuracionEmpresa.create({
        data: { ...this.datos(dto), razonSocial: dto.razonSocial.trim(), nit: dto.nit.trim() },
        select: CAMPOS,
      });
    }

    return this.prisma.configuracionEmpresa.update({
      where: { id: actual.id },
      data: this.datos(dto),
      select: CAMPOS,
    });
  }

  /** Solo los campos presentes en el DTO (un `undefined` no debe borrar nada). */
  private datos(dto: ActualizarEmpresaDto) {
    const limpio = (v?: string) => (v === undefined ? undefined : v.trim() || null);
    return {
      ...(dto.razonSocial !== undefined ? { razonSocial: dto.razonSocial.trim() } : {}),
      ...(dto.nit !== undefined ? { nit: dto.nit.trim() } : {}),
      ...(dto.dv !== undefined ? { dv: limpio(dto.dv) } : {}),
      ...(dto.direccion !== undefined ? { direccion: limpio(dto.direccion) } : {}),
      ...(dto.telefono !== undefined ? { telefono: limpio(dto.telefono) } : {}),
      ...(dto.email !== undefined ? { email: limpio(dto.email) } : {}),
      ...(dto.logoUrl !== undefined ? { logoUrl: limpio(dto.logoUrl) } : {}),
      ...(dto.redondeoCop !== undefined ? { redondeoCop: dto.redondeoCop } : {}),
      ...(dto.basculaActiva !== undefined ? { basculaActiva: dto.basculaActiva } : {}),
      ...(dto.basculaPrefijo !== undefined ? { basculaPrefijo: dto.basculaPrefijo } : {}),
      ...(dto.basculaDivisorPeso !== undefined
        ? { basculaDivisorPeso: dto.basculaDivisorPeso }
        : {}),
    };
  }
}
