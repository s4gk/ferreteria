import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { TraspasoService } from './traspaso.service';

/**
 * La bandeja mínima de los traspasos: ver cuáles están en manos de una persona
 * y devolverle una al agente cuando el asesor ya terminó.
 *
 * Es un endpoint y no una pantalla a propósito: la pantalla se decide cuando se
 * sepa quién atiende (¿el cajero desde el POS?, ¿un asesor desde su teléfono?),
 * y mientras tanto lo que no puede faltar es la forma de SOLTAR una conversación
 * sin esperar a que caduque. Va detrás del mismo permiso que el panel del bot.
 */
@ApiTags('whatsapp')
@Controller('wa-traspasos')
export class TraspasoController {
  constructor(private readonly traspaso: TraspasoService) {}

  @Get()
  @RequierePermisos('config.administrar')
  @ApiOperation({ summary: 'Conversaciones de WhatsApp que atiende una persona ahora mismo' })
  listar() {
    return { configurado: this.traspaso.configurado, enCurso: this.traspaso.enCurso() };
  }

  @Post('liberar')
  @RequierePermisos('config.administrar')
  @ApiOperation({ summary: 'Devolver una conversación al agente' })
  liberar(@Body() body: { convKey: string }) {
    this.traspaso.release(body.convKey);
    return { ok: true, convKey: body.convKey };
  }
}
