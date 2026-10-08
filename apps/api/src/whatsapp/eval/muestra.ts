/**
 * Una conversación de muestra contra el agente REAL, para MIRAR cómo habla.
 *
 *   pnpm --filter @ferreteria/api eval:wa      → mide si acierta
 *   npx ts-node ... eval/muestra.ts            → enseña cómo suena
 *
 * El banco de preguntas comprueba subcadenas y herramientas: eso atrapa una
 * mentira, pero no atrapa un «Disponemos de varios tipos de cemento. ¿Hay algo
 * más en lo que pueda ayudarle?». Para el tono no hay assert que valga: hay que
 * leerlo. Este guion recorre saludo, catálogo, algo que no está, conocimiento,
 * cotización y confirmación, que es donde se nota si suena a persona o a menú.
 *
 * Usa el mismo motor de producción —`opcionesDelMotor`— con el transporte
 * capturado. Cambiar `WHATSAPP_BOT_MODEL` delante del comando compara modelos:
 * así se vio que con `gpt-4o-mini` el bot pide confirmación por su cuenta antes
 * de llamar a `cotizar` (y la persona termina diciendo que sí dos veces),
 * mientras que con `gpt-4o` no pasa.
 */
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AgentEngine, InMemoryMemoryProvider, InMemorySessionStore, createEvalRig } from '@s4gk/wa-agent';
import { AppModule } from '../../app.module';
import { AgenteService } from '../agente.service';
import { IdentidadService } from '../identidad.service';

const GUION = [
  'buenas',
  'necesito algo para pegar tubo de pvc',
  '¿y cuánto vale?',
  '¿a qué hora abren los domingos?',
  '¿cuál es la dirección de la sede de aguazul?',
  'listo, cotíceme 10 bultos de cemento gris y 2 galones de pintura blanca',
  'sí',
];

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const config = app.get(ConfigService);
  const agente = app.get(AgenteService);
  const identidad = app.get(IdentidadService);
  const apiKey = config.get<string>('OPENAI_API_KEY')!;
  const rig = createEvalRig();
  const engine = new AgentEngine({
    ...agente.opcionesDelMotor(apiKey, [rig.transport]),
    store: new InMemorySessionStore(),
    telemetry: rig.telemetry,
    typingIndicator: false,
    rateLimiter: { allow: async () => true },
    memoryProvider: new InMemoryMemoryProvider(),
    logger: { log: () => {}, warn: () => {}, error: () => {} },
  });
  await engine.start();
  const from = '573000000001';
  const user = await identidad.resolveUser(from);
  console.log(`\n── cliente ${from} (${user ? user.name : 'sin resolver'}) ──\n`);
  for (const texto of GUION) {
    rig.transport.clear();
    console.log(`👤  ${texto}`);
    await rig.transport.ask(from, texto);
    for (let i = 0; i < 60 && !rig.transport.sent.length; i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    for (const salida of rig.transport.sent) console.log(`🤖  ${salida}\n`);
    if (!rig.transport.sent.length) console.log('🤖  (sin respuesta)\n');
  }
  await app.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
