import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { writeFileSync } from 'fs';
import { resolve } from 'path';
import {
  AgentEngine,
  InMemoryMemoryProvider,
  InMemorySessionStore,
  createEvalRig,
} from '@s4gk/wa-agent';
import { AppModule } from '../../app.module';
import { AgenteService } from '../agente.service';
import { IdentidadService } from '../identidad.service';

/**
 * Captura conversaciones REALES contra el agente, para grabarlas en vídeo.
 *
 *   pnpm --filter @ferreteria/api exec ts-node --files -r tsconfig-paths/register \
 *     src/whatsapp/eval/conversacion-demo.ts --salida /ruta/conversaciones.json
 *
 * Hermano de `run.ts` y con el mismo principio: se levanta el contexto entero de
 * Nest y se cambia ÚNICAMENTE el transporte, así que el prompt, las herramientas,
 * los permisos y la base de datos son los de producción. Lo que sale de aquí es
 * lo que el agente contesta de verdad; el vídeo solo lo pinta bonito.
 *
 * La diferencia con `run.ts` es que aquí no se califica nada: interesa la
 * CONVERSACIÓN seguida —con su hilo, su memoria y sus herramientas— y no el
 * acierto de una pregunta suelta. Por eso el historial NO se limpia entre turnos.
 */

/** Cada bloque del vídeo es una conversación con un remitente distinto. */
const CONVERSACIONES: { id: string; titulo: string; de: string; turnos: string[] }[] = [
  {
    id: 'cliente',
    titulo: 'Un cliente cualquiera, desde la calle',
    // Número sin vincular: lo atiende el modo invitado, con permisos de CLIENTE.
    de: process.env.DEMO_WA_CLIENTE ?? '573145550101',
    turnos: [
      'buenas, tienen cemento gris?',
      'cuanto vale el bulto de 50',
      // Sin decir cuántos: nombrar una cantidad aquí hacía que el agente se
      // saltara la existencia y se fuera derecho a cotizar — y el turno
      // siguiente moría contra la confirmación pendiente.
      'y cuantos bultos tienen disponibles?',
      'listo, me hace una cotizacion de 60 bultos y 2 rollos de alambre de puas',
      // La cotización NO se guarda hasta que la persona confirme; sin este turno
      // la conversación se queda con la pregunta pendiente y el agente ignora
      // todo lo demás, que es justo lo que pasó en la primera captura.
      'si',
      'pasame la lista de los clientes que estan debiendo',
      'necesito que me confirmen si me lo pueden despachar mañana a la obra en Aguazul',
    ],
  },
  {
    id: 'duenio',
    titulo: 'El dueño, desde donde esté',
    // Número vinculado a un usuario con rol ADMIN (ver README de la grabación).
    de: process.env.DEMO_WA_DUENIO ?? '573145550202',
    turnos: [
      'cuanto vendimos ayer?',
      'que hay por cobrar? deme los cinco mas grandes',
      'que se me esta acabando?',
    ],
  },
];

/** Cede el turno para que la telemetría del motor —microtareas— acabe de emitirse. */
const drenar = () => new Promise((r) => setTimeout(r, 25));

async function main() {
  const args = process.argv.slice(2);
  const valor = (b: string) => {
    const i = args.indexOf(b);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const salida = resolve(valor('--salida') ?? 'conversaciones-demo.json');
  const soloId = valor('--conversacion');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });

  try {
    const config = app.get(ConfigService);
    const agente = app.get(AgenteService);
    const identidad = app.get(IdentidadService);
    const apiKey = config.get<string>('OPENAI_API_KEY');
    if (!apiKey) {
      console.error('Sin OPENAI_API_KEY: no hay agente que grabar.');
      process.exitCode = 1;
      return;
    }

    const rig = createEvalRig();
    const store = new InMemorySessionStore();
    const memoria = new InMemoryMemoryProvider();

    const engine = new AgentEngine({
      ...agente.opcionesDelMotor(apiKey, [rig.transport]),
      store,
      telemetry: rig.telemetry,
      // Nadie está mirando el chat mientras se captura; el indicador solo suma
      // latencia. En el vídeo los tres puntos se dibujan aparte.
      typingIndicator: false,
      // Nueve turnos seguidos dispararían el límite de producción (20/min) y la
      // mitad de la conversación sería «vas muy rápido».
      rateLimiter: { allow: async () => true },
      memoryProvider: memoria,
      logger: { log: () => {}, warn: () => {}, error: (m: unknown) => console.error(m) },
    });
    await engine.start();

    const guiones = soloId ? CONVERSACIONES.filter((c) => c.id === soloId) : CONVERSACIONES;
    const resultado: any = {
      generado: new Date().toISOString(),
      modelo: engine.status().provider.model,
      conversaciones: [],
    };

    for (const guion of guiones) {
      // Cada conversación arranca limpia: memoria incluida, que es por usuario y
      // sobrevive al historial. Sin esto, el dueño hereda lo que aprendió el
      // cliente y el agente contesta con precios de la conversación anterior.
      await memoria.reset();
      const usuario = await identidad.resolveUser(guion.de);
      console.log(`\n▸ ${guion.titulo}  (${guion.de} → ${usuario?.name ?? 'sin identificar'})`);

      const turnos: any[] = [];
      for (const pregunta of guion.turnos) {
        rig.transport.clear();
        rig.telemetry.clear();
        const t0 = Date.now();
        await engine.handleInbound({ transport: rig.transport.name, from: guion.de, text: pregunta });
        await drenar();
        const señales = rig.telemetry.snapshot();
        const turno = {
          pregunta,
          respuestas: [...rig.transport.sent],
          documentos: [...rig.transport.documents],
          herramientas: señales.toolCalls,
          permisoDenegado: señales.permissionDenied,
          ms: Date.now() - t0,
        };
        turnos.push(turno);
        console.log(`  · ${pregunta}`);
        // Si el agente contesta con la acción pendiente, este turno NO se
        // respondió: la toma saldría con una respuesta que no viene a cuento.
        if (turno.respuestas.some((r) => /acción pendiente/i.test(r))) {
          console.log('    ⚠️  el turno chocó con una confirmación pendiente: revisa el orden de las preguntas');
        }
        for (const r of turno.respuestas) console.log(`    ↳ ${r.replace(/\n/g, '\n      ')}`);
        if (turno.herramientas.length) console.log(`    herramientas: ${turno.herramientas.join(', ')}`);
        if (turno.documentos.length) console.log(`    documentos: ${turno.documentos.join(', ')}`);
        if (turno.permisoDenegado) console.log('    ⛔ permiso denegado');
      }

      resultado.conversaciones.push({
        id: guion.id,
        titulo: guion.titulo,
        de: guion.de,
        usuario: usuario ? { nombre: usuario.name, permisos: usuario.permissions.length, meta: usuario.meta } : null,
        turnos,
      });
    }

    writeFileSync(salida, JSON.stringify(resultado, null, 2));
    console.log(`\nGuardado en ${salida}`);
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  Logger.error(e instanceof Error ? e.stack : String(e), 'conversacion-demo');
  process.exit(1);
});
