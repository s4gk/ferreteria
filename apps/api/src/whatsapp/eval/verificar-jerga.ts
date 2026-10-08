/**
 * ¿Encuentra el catálogo lo que el cliente pidió CON SUS PALABRAS?
 *
 *   npx ts-node --files -r tsconfig-paths/register src/whatsapp/eval/verificar-jerga.ts
 *
 * No mide al modelo: mide la BÚSQUEDA, que es donde se pierde la venta antes de
 * que el modelo llegue a redactar nada. Cada frase de abajo es de las que se
 * dicen en un mostrador —el trabajo en vez del producto, la palabra de otra
 * región, la marca vuelta nombre común— y para cada una se exige que la consulta
 * devuelva al menos un producto CON EXISTENCIA.
 *
 * La segunda lista es la que salva a la primera. Traducir jerga es fácil de
 * pasarse de rosca: una tabla demasiado suelta acaba encontrando algo para todo
 * y el agente deja de saber decir «eso no lo manejamos», que es peor que no
 * entender. Esas frases DEBEN devolver cero, y si alguna empieza a devolver
 * algo, la traducción se volvió una máquina tragamonedas.
 *
 * Se ejecuta contra el toolset REAL y la base REAL: los nombres del catálogo son
 * el juez, no una copia en el guion.
 */
import { NestFactory } from '@nestjs/core';
import type { ToolContext } from '@s4gk/wa-agent';
import { AppModule } from '../../app.module';
import { ConsultasToolset } from '../consultas.toolset';

/** Frases de cliente que TIENEN que encontrar algo. */
const DEBE_ENCONTRAR = [
  // El trabajo, no el producto.
  'necesito algo para pegar tubo de pvc',
  'que tienen para pegar ceramica',
  'algo para pegar madera',
  'necesito tapar unas goteras',
  'algo para las filtraciones de la placa',
  'pintura para rejas',
  // La palabra de otra región.
  'clavos de 2 pulgadas',
  'tarugos para colgar un cuadro',
  'una llave allen',
  'focos led',
  'tomacorriente doble',
  'apagador sencillo',
  'un multitoma',
  'esmeril de 4 1/2',
  'un desarmador de estrella',
  'llave inglesa',
  'sierra para metal',
  'un grifo para el lavamanos',
  'inodoro de dos piezas',
  'motobomba',
  'hierro de 1/2',
  'la chapa de la puerta',
  'goznes de 3 pulgadas',
  'una peinilla',
  'fertilizante',
  'mascarillas',
  'copia de llave',
  // La marca vuelta nombre común.
  'colbon',
  'varsol',
  'teja de eternit',
];

/** Frases que NO se manejan aquí y deben seguir devolviendo cero. */
const DEBE_QUEDAR_VACIO = [
  'una escalera de aluminio',
  'una motosierra',
  'vidrio templado de 6mm',
  'un aire acondicionado',
  'una batería para carro',
];

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
  const consultas = app.get(ConsultasToolset);
  // Contexto mínimo: solo lectura y sin conversación, para que ninguna consulta
  // herede el hilo de la anterior y cada frase se mida sola.
  const ctx = {
    user: { id: 'verificacion', name: 'Verificación', permissions: ['inventario.leer'], meta: {} },
    convKey: '',
    committing: false,
    can: () => true,
    canStrict: () => true,
    preparePending: () => '',
    sendDocument: async () => false,
    audit: async () => {},
  } as unknown as ToolContext;

  let fallos = 0;

  const consultar = async (frase: string) => {
    const crudo = await consultas.execute('buscar_producto', { texto: frase }, ctx);
    const r = JSON.parse(crudo) as {
      disponibles?: Array<{ nombre: string }>;
      entendido_como?: string;
    };
    return { hay: r.disponibles ?? [], entendido: r.entendido_como };
  };

  console.log('\n── debe encontrar ───────────────────────────────────────────\n');
  for (const frase of DEBE_ENCONTRAR) {
    const { hay, entendido } = await consultar(frase);
    const ok = hay.length > 0;
    if (!ok) fallos++;
    const traduccion = entendido ? ` [${entendido}]` : '';
    console.log(
      `${ok ? '✅' : '❌'} ${frase}${traduccion}\n   → ${
        hay.length ? hay.slice(0, 3).map((p) => p.nombre).join(' · ') : 'NADA'
      }`,
    );
  }

  console.log('\n── debe quedar vacío ────────────────────────────────────────\n');
  for (const frase of DEBE_QUEDAR_VACIO) {
    const { hay } = await consultar(frase);
    const ok = hay.length === 0;
    if (!ok) fallos++;
    console.log(
      `${ok ? '✅' : '❌'} ${frase}${ok ? '' : `\n   → devolvió ${hay.slice(0, 3).map((p) => p.nombre).join(' · ')}`}`,
    );
  }

  const total = DEBE_ENCONTRAR.length + DEBE_QUEDAR_VACIO.length;
  console.log(`\n${total - fallos}/${total} · ${fallos ? `${fallos} por revisar` : 'todo en orden'}\n`);
  await app.close();
  process.exit(fallos ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
