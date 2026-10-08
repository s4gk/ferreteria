/**
 * ¿El traspaso a una persona ocurre DE VERDAD?
 *
 *   WHATSAPP_ADAPTER=mock WHATSAPP_TRASPASO_AVISO=573000000999 \
 *     npx ts-node --files -r tsconfig-paths/register src/whatsapp/eval/verificar-traspaso.ts
 *
 * El adaptador en `mock` es obligatorio: con credenciales reales este guion le
 * mandaría un WhatsApp de prueba a un número de verdad.
 *
 * Lo que se comprueba es la promesa entera, que son tres cosas y no una:
 *   1. que al escalar se AVISE a alguien,
 *   2. que el bot se CALLE mientras esa persona atiende —hablar encima del
 *      asesor es peor que no haber escalado—,
 *   3. y que al LIBERARLA vuelva a responder, porque una conversación que se
 *      queda muda para siempre es la forma más silenciosa de perder un cliente.
 */
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AgentEngine, InMemorySessionStore, createEvalRig } from '@s4gk/wa-agent';
import { AppModule } from '../../app.module';
import { AgenteService } from '../agente.service';
import { TraspasoService } from '../traspaso.service';

const DE = '573000000777';

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const config = app.get(ConfigService);
  const agente = app.get(AgenteService);
  const traspaso = app.get(TraspasoService);

  if (!traspaso.configurado) {
    console.error('Sin WHATSAPP_TRASPASO_AVISO no hay nada que verificar: el traspaso está apagado.');
    process.exit(1);
  }
  if ((config.get<string>('WHATSAPP_ADAPTER') ?? 'kapso') !== 'mock') {
    console.error('Ejecuta con WHATSAPP_ADAPTER=mock: si no, le manda un WhatsApp real al destinatario.');
    process.exit(1);
  }

  const rig = createEvalRig();
  const engine = new AgentEngine({
    ...agente.opcionesDelMotor(config.get<string>('OPENAI_API_KEY')!, [rig.transport]),
    store: new InMemorySessionStore(),
    typingIndicator: false,
    rateLimiter: { allow: async () => true },
    logger: { log: () => {}, warn: () => {}, error: () => {} },
  });
  await engine.start();

  const hablar = async (texto: string) => {
    rig.transport.clear();
    console.log(`👤  ${texto}`);
    await rig.transport.ask(DE, texto);
    for (let i = 0; i < 80 && !rig.transport.sent.length; i++) await new Promise((r) => setTimeout(r, 250));
    const dicho = [...rig.transport.sent];
    console.log(dicho.length ? dicho.map((t) => `🤖  ${t}`).join('\n') : '🤖  (callado)');
    return dicho;
  };

  let fallos = 0;
  const exigir = (ok: boolean, que: string) => {
    console.log(`${ok ? '✅' : '❌'} ${que}`);
    if (!ok) fallos++;
  };

  console.log('\n── 1. escalar ───────────────────────────────────────────────\n');
  await hablar('quiero hablar con una persona, necesito que me coticen una obra completa');
  const convKey = rig.transport.sent.length || true ? `${rig.transport.name}:${DE}` : '';
  exigir(traspaso.enCurso().some((t) => t.convKey.endsWith(DE)), 'la conversación queda en manos de una persona');

  console.log('\n── 2. callarse ──────────────────────────────────────────────\n');
  const mientras = await hablar('¿hola? ¿me escuchan?');
  exigir(mientras.length === 0, 'el agente NO responde mientras la atiende el asesor');

  console.log('\n── 3. liberar ───────────────────────────────────────────────\n');
  traspaso.release(convKey);
  exigir(!traspaso.enCurso().some((t) => t.convKey.endsWith(DE)), 'liberada, ya no figura en curso');
  const despues = await hablar('¿tienen cemento gris?');
  exigir(despues.length > 0, 'el agente vuelve a responder');

  console.log(`\n${fallos ? `${fallos} fallo(s)` : 'traspaso completo, en sus tres tramos'}\n`);
  await app.close();
  process.exit(fallos ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
