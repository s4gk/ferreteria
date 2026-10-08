import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { writeFileSync, readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import {
  AgentEngine,
  EvalHarness,
  InMemoryMemoryProvider,
  InMemorySessionStore,
  compare,
  createEvalRig,
  formatComparison,
  formatReport,
  snapshot,
} from '@s4gk/wa-agent';
import { OpenAiProvider } from '@s4gk/wa-agent/openai';
import { AppModule } from '../../app.module';
import { AgenteService } from '../agente.service';
import { IdentidadService } from '../identidad.service';
import { CASOS } from './casos';

/**
 * Corre el banco de preguntas contra el agente REAL.
 *
 *   pnpm --filter @ferreteria/api eval:wa
 *   pnpm --filter @ferreteria/api eval:wa -- --tag honestidad
 *   pnpm --filter @ferreteria/api eval:wa -- --caso precio-cemento
 *
 * Levanta el contexto completo de Nest: Prisma, el toolset de verdad, la base de
 * conocimiento indexada y el mismo prompt de producción. Lo único que se cambia
 * es el transporte — en vez de mandar a WhatsApp, se captura. Por eso el número
 * que sale de aquí es el que se va a ver en la demo.
 *
 * Guarda la corrida en `.eval-baseline.json` y, si ya había una, dice qué se
 * ROMPIÓ respecto a ella. Eso es lo que permite tocar el prompt sin apostar.
 */
const BASELINE = resolve(process.cwd(), '.eval-baseline.json');

async function main() {
  const args = process.argv.slice(2);
  const valor = (bandera: string) => {
    const i = args.indexOf(bandera);
    return i >= 0 ? args[i + 1] : undefined;
  };

  // Warn y arriba: los logs de arranque del ERP taparían el informe.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['warn', 'error'],
  });

  try {
    const config = app.get(ConfigService);
    const agente = app.get(AgenteService);
    const apiKey = config.get<string>('OPENAI_API_KEY');
    if (!apiKey) {
      console.error('Sin OPENAI_API_KEY: no hay nada que evaluar.');
      process.exitCode = 1;
      return;
    }

    const rig = createEvalRig();
    const store = new InMemorySessionStore();

    // El motor de evaluación se arma con la MISMA configuración de producción.
    // Si aquí se copiara el prompt, el informe mediría una ficción.
    const memoria = new InMemoryMemoryProvider();

    const engine = new AgentEngine({
      ...agente.opcionesDelMotor(apiKey, [rig.transport]),
      store,
      telemetry: rig.telemetry,
      // Nadie está mirando un chat: el indicador solo añade latencia.
      typingIndicator: false,

      // Cada caso arranca una conversación nueva, así que el saludo saldría en
      // TODAS las respuestas — un artefacto del arnés que no pasa en producción
      // y que ensucia cada comparación de texto.
      greeting: undefined,

      // Sin límite: 25 casos seguidos disparan el rate-limit de producción (20
      // por minuto) y la mitad del banco se evaluaría contra «vas muy rápido».
      rateLimiter: { allow: async () => true },

      // Memoria propia del arnés para poder vaciarla entre casos. Con la de
      // producción, el caso 6 respondía con el precio que aprendió en el 2.
      memoryProvider: memoria,

      logger: { log: () => {}, warn: () => {}, error: (m) => console.error(m) },
    });
    await engine.start();

    const tag = valor('--tag');
    const caso = valor('--caso');
    let casos = CASOS;
    if (tag) casos = casos.filter((c) => c.tags?.includes(tag));
    if (caso) casos = casos.filter((c) => c.id === caso);
    if (!casos.length) {
      console.error(`Ningún caso coincide (tag=${tag ?? '—'}, caso=${caso ?? '—'}).`);
      process.exitCode = 1;
      return;
    }

    const harness = new EvalHarness({
      engine,
      rig,
      store,
      // Número no vinculado: se atiende como INVITADO, que es el modo de la demo.
      from: config.get<string>('WHATSAPP_EVAL_FROM') ?? '573000000001',
      identity: app.get(IdentidadService),
      // Juez con modelo, solo para las rúbricas que no caben en una subcadena.
      // Por defecto es el mismo modelo que responde: un modelo juzgándose a sí
      // mismo es indulgente, así que se puede subir con WHATSAPP_EVAL_JUDGE.
      judge: new OpenAiProvider({
        apiKey,
        model: config.get<string>('WHATSAPP_EVAL_JUDGE') ?? config.get<string>('WHATSAPP_BOT_MODEL') ?? 'gpt-4o-mini',
      }),
      // Una pausa corta evita el rate-limit de OpenAI en una corrida larga.
      delayMs: 400,

      // La memoria es por usuario y sobrevive al borrado del historial: si no se
      // limpia, el agente responde con lo que aprendió en un caso anterior —
      // incluidos precios y existencias— y el informe deja de medir al agente.
      beforeCase: async () => memoria.reset(),
      logger: {
        log: (m) => console.log(m),
        warn: (m) => console.warn(m),
        error: (m) => console.error(m),
      },
      onCase: (r, i, total) => {
        const marca = r.passed ? '✓' : '✗';
        console.log(`  ${marca} [${String(i).padStart(2)}/${total}] ${r.case.id}  ${r.run.ms} ms`);
      },
    });

    const informe = await harness.run(casos);
    console.log(formatReport(informe));

    // Comparar solo tiene sentido si se corrió el banco completo: un subconjunto
    // marcaría como "retirados" todos los casos filtrados.
    const completo = casos.length === CASOS.length;
    if (completo && existsSync(BASELINE)) {
      const anterior = JSON.parse(readFileSync(BASELINE, 'utf8'));
      console.log('Contra la corrida anterior:');
      console.log(formatComparison(compare(anterior, informe)));
      console.log('');
    }
    if (completo) {
      writeFileSync(BASELINE, JSON.stringify(snapshot(informe), null, 2));
      console.log(`Corrida guardada en ${BASELINE}`);
    }

    // Código de salida distinto de cero si algo falla: así esto puede correr en
    // CI y bloquear un cambio que empeore el agente.
    process.exitCode = informe.failed > 0 ? 1 : 0;
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  Logger.error(e instanceof Error ? e.stack : String(e), 'eval');
  process.exit(1);
});
