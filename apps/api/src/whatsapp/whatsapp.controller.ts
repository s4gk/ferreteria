import { Body, Controller, Get, HttpCode, Post, Query, Req, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { RequierePermisos } from '../common/decorators/permissions.decorator';
import { AgenteService } from './agente.service';

/**
 * Webhook de WhatsApp. Es deliberadamente delgado: valida la firma y le pasa el
 * cuerpo al transporte de `@s4gk/wa-agent`, que normaliza el mensaje y se lo
 * entrega al motor. Aquí no vive nada de lógica de conversación.
 *
 *  · `@Public()` — lo llama el proveedor, no un usuario: no hay token que mandar,
 *    la credencial es la firma HMAC.
 *  · `@SkipThrottle()` — una ráfaga legítima de mensajes no puede quedar bloqueada
 *    por el límite pensado para navegadores. El motor ya trae rate-limit POR
 *    USUARIO, que es el que de verdad importa aquí.
 *  · Se responde 200 de inmediato: el proveedor reintenta ante cualquier demora,
 *    y un reintento es un mensaje duplicado para el cliente.
 *
 * En el servidor de demos el evento no llega directo sino por `wa-router`
 * (/home/dev/wa-router), el interruptor que reparte un número entre sistemas
 * (`wa-switch ferreteria`). Para el backend es transparente.
 */
@Controller('whatsapp')
@ApiExcludeController()
@SkipThrottle()
export class WhatsappController {
  constructor(private readonly agente: AgenteService) {}

  /** Handshake de alta del webhook (estilo Meta). */
  @Public()
  @Get('webhook')
  verificar(
    @Query('hub.mode') modo: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') reto: string,
    @Res() res: Response,
  ) {
    const esperado = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ?? '';
    if (modo === 'subscribe' && esperado && token === esperado) return res.status(200).send(reto);
    return res.status(403).send('forbidden');
  }

  @Public()
  @Post('webhook')
  @HttpCode(200)
  recibir(@Req() req: Request & { rawBody?: Buffer }, @Body() cuerpo: unknown, @Res() res: Response) {
    const transporte = this.agente.transporte;
    if (!transporte) return res.status(503).send('agente no configurado');

    // La firma va sobre los bytes EXACTOS del cuerpo; por eso se usa `rawBody`
    // (habilitado en main.ts) y no el JSON ya parseado.
    const firma = req.header('x-webhook-signature') ?? req.header('x-hub-signature-256');
    if (!transporte.verifySignature(req.rawBody, firma)) {
      return res.status(401).send('firma inválida');
    }

    res.status(200).send('ok');
    // El trabajo va después de responder, nunca antes.
    transporte.processWebhook(cuerpo);
  }

  /** Estado del agente para administración (modelo, transporte, credenciales). */
  @RequierePermisos('config.administrar')
  @Get('estado')
  estado() {
    return this.agente.status();
  }
}
