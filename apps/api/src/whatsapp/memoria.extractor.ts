import { Injectable, Logger } from '@nestjs/common';
import type { MemoryExtractor, MemoryFact, MemorySchema, Turn } from '@s4gk/wa-agent';

/**
 * Extractor de hechos para la memoria del agente.
 *
 * La librería define QUÉ es un hecho y dónde se guarda, pero deja al anfitrión
 * decidir CÓMO se extraen: es lo único que depende del negocio. Aquí se le pide
 * a un modelo barato que lea el último intercambio y devuelva solo los hechos
 * que encajen en el esquema, en JSON.
 *
 * Dos decisiones que evitan que la memoria se convierta en un problema:
 *
 *  · **Nunca lanza.** Si el modelo falla o devuelve basura, se devuelve una lista
 *    vacía. Recordar es un extra: que falle no puede tumbar una conversación que
 *    ya se respondió bien.
 *  · **Solo claves del esquema.** Lo que el modelo invente fuera de la lista se
 *    descarta aquí, no se guarda "por si acaso". La memoria crece con lo que el
 *    negocio dijo que importa, no con lo que al modelo le pareció interesante.
 */
@Injectable()
export class MemoriaExtractor implements MemoryExtractor {
  private readonly logger = new Logger(MemoriaExtractor.name);

  private get apiKey() {
    return process.env.OPENAI_API_KEY ?? '';
  }
  /** Modelo aparte y más barato: extraer hechos no necesita el modelo del bot. */
  private get modelo() {
    return process.env.WHATSAPP_MEMORIA_MODELO ?? 'gpt-4o-mini';
  }

  async extract(turns: Turn[], schema: MemorySchema[]): Promise<MemoryFact[]> {
    if (!this.apiKey || !schema.length || !turns.length) return [];

    const conversacion = turns
      .slice(-6)
      .map((t) => `${t.role === 'user' ? 'CLIENTE' : 'ASISTENTE'}: ${this.texto(t)}`)
      .filter((l) => l.length > 12)
      .join('\n')
      .slice(0, 4000);
    if (!conversacion) return [];

    const claves = schema.map((s) => `- ${s.key}: ${s.description}`).join('\n');
    const instrucciones = [
      'Lee la conversación y extrae ÚNICAMENTE los hechos duraderos que encajen en',
      'esta lista de claves:',
      claves,
      '',
      'Reglas:',
      '- Si un hecho no está dicho de forma explícita, NO lo inventes: omítelo.',
      '- Nada de datos de un solo uso (lo que preguntó hoy no es un hecho duradero).',
      '- Valores cortos, en español.',
      '',
      'Responde SOLO con JSON: {"hechos":[{"key":"…","value":"…"}]}. Sin hechos: {"hechos":[]}.',
    ].join('\n');

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({
          model: this.modelo,
          response_format: { type: 'json_object' },
          temperature: 0,
          max_tokens: 300,
          messages: [
            { role: 'system', content: instrucciones },
            { role: 'user', content: conversacion },
          ],
        }),
      });
      if (!res.ok) {
        this.logger.warn(`El extractor de memoria falló (${res.status}); no se guardan hechos.`);
        return [];
      }
      const datos = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const crudo = JSON.parse(datos.choices?.[0]?.message?.content ?? '{}') as {
        hechos?: Array<{ key?: string; value?: string }>;
      };

      const permitidas = new Set(schema.map((s) => s.key));
      const ahora = new Date().toISOString();
      return (crudo.hechos ?? [])
        .filter((h) => h.key && h.value && permitidas.has(h.key))
        .slice(0, 10)
        .map((h) => ({
          key: h.key!,
          value: String(h.value).slice(0, 200),
          source: 'extractor',
          updatedAt: ahora,
        }));
    } catch (e) {
      this.logger.warn(`No se pudieron extraer hechos: ${(e as Error).message}`);
      return [];
    }
  }

  /** Los turnos vienen en formato neutral; solo interesa el texto plano. */
  private texto(turn: Turn): string {
    const contenido = (turn as { content?: unknown }).content;
    if (typeof contenido === 'string') return contenido;
    if (Array.isArray(contenido)) {
      return contenido
        .map((c) => (typeof c === 'string' ? c : ((c as { text?: string })?.text ?? '')))
        .join(' ');
    }
    return '';
  }
}
