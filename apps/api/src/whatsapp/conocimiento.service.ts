import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  KnowledgeIngestor,
  VectorKnowledgeProvider,
  source,
  type EmbeddingFn,
  type IndexedDocument,
  type KnowledgeStore,
  type StoredChunk,
} from '@s4gk/wa-agent';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Base de conocimiento del agente: lo que la ferretería SABE y no cabe en una
 * consulta.
 *
 * La división es la que evita que el bot mienta:
 *   · Lo VOLÁTIL —existencias, precios, ventas, cartera— va por herramienta, con
 *     una consulta real en el momento de preguntar.
 *   · Lo ESTABLE —garantías, condiciones de crédito, descripciones, sedes,
 *     procedimientos— va por aquí.
 *
 * Indexar existencias sería el error clásico: un vector es una foto del momento
 * en que se indexó, y un bot que afirma "hay 40 bultos" desde un índice de la
 * semana pasada hace más daño que uno que dice "déjame consultar".
 *
 * La mecánica —trocear, detectar cambios, vectorizar, buscar— la pone
 * `@s4gk/wa-agent`. Aquí solo se declara qué es la información de este negocio y
 * dónde se guarda.
 */
@Injectable()
export class ConocimientoService implements KnowledgeStore, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ConocimientoService.name);
  private proveedor: VectorKnowledgeProvider | null = null;
  private temporizador: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private get modeloEmbedding(): string {
    return this.config.get<string>('EMBEDDING_MODEL') ?? 'text-embedding-3-small';
  }

  get habilitado(): boolean {
    return !!this.config.get<string>('OPENAI_API_KEY');
  }

  /**
   * Vectoriza con la API de OpenAI. El MISMO modelo tiene que usarse al indexar
   * y al buscar: vectores de modelos distintos no se parecen a nada.
   */
  private readonly embed: EmbeddingFn = async (texto: string) => {
    const res = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.get<string>('OPENAI_API_KEY')}`,
      },
      body: JSON.stringify({ model: this.modeloEmbedding, input: texto.slice(0, 8000) }),
    });
    if (!res.ok) throw new Error(`OpenAI embeddings ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const datos = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    const vector = datos.data?.[0]?.embedding;
    if (!vector?.length) throw new Error('OpenAI devolvió un embedding vacío.');
    return vector;
  };

  /**
   * Al arrancar se indexa lo que falte, en segundo plano. Sin esto, una
   * instalación nueva tendría el agente sin conocimiento hasta la primera
   * madrugada, y nadie entendería por qué "no sabe nada".
   */
  async onModuleInit(): Promise<void> {
    if (!this.habilitado) return;
    void this.reindexar().catch((e) =>
      this.logger.warn(`No se pudo indexar el conocimiento al arrancar: ${(e as Error).message}`),
    );

    /**
     * Reindexado periódico: es lo que hace que el agente "se vaya alimentando".
     * Con `setInterval` y no con `@nestjs/schedule` porque este proyecto ya
     * programa así (ver `reintento-dian.service`) y no vale la pena traer una
     * dependencia para una sola tarea.
     *
     * Es barato repetirlo: solo se vectoriza lo que cambió desde la vez anterior.
     */
    const horas = Math.max(1, Number(this.config.get('KNOWLEDGE_REINDEX_HOURS')) || 6);
    this.temporizador = setInterval(
      () => {
        void this.reindexar().catch((e) =>
          this.logger.warn(`Reindexado periódico falló: ${(e as Error).message}`),
        );
      },
      horas * 60 * 60 * 1000,
    );
    // Que un reindexado no impida apagar el proceso.
    this.temporizador.unref?.();
    this.logger.log(`Conocimiento: reindexado automático cada ${horas} h.`);
  }

  onModuleDestroy(): void {
    if (this.temporizador) clearInterval(this.temporizador);
  }

  /** Proveedor de búsqueda que se le pasa al motor del agente. */
  proveedorDeConocimiento(): VectorKnowledgeProvider {
    this.proveedor ??= new VectorKnowledgeProvider({
      load: () => this.loadChunks(),
      embed: this.embed,
      // Por debajo de este parecido, el fragmento es ruido. Y el ruido es peor
      // que el silencio: el modelo lo respondería con total seguridad.
      minScore: Number(this.config.get('KNOWLEDGE_MIN_SCORE')) || 0.3,
      limit: Number(this.config.get('KNOWLEDGE_LIMIT')) || 4,
      logger: {
        log: (m) => this.logger.log(m),
        warn: (m) => this.logger.warn(m),
        error: (m) => this.logger.error(m),
      },
    });
    return this.proveedor;
  }

  // ─────────────────────────────────────────────── qué sabe esta ferretería
  /**
   * Las fuentes. Esto es lo ÚNICO específico del negocio: cambiarlas adapta el
   * agente a otro rubro sin tocar una línea de la librería.
   */
  private fuentes() {
    return [
      // Catálogo: para responder "¿qué es una pulidora de banco?" o "¿qué
      // diferencia hay entre estos dos cementos?". El PRECIO y las EXISTENCIAS
      // no van aquí: eso se consulta en vivo.
      source('productos', async () => {
        const productos = await this.prisma.producto.findMany({
          where: { activo: true, descripcion: { not: null } },
          select: {
            id: true,
            sku: true,
            nombre: true,
            descripcion: true,
            categoria: { select: { nombre: true } },
          },
        });
        return productos.map((p) => ({
          id: `producto:${p.id}`,
          title: p.nombre,
          text: [p.descripcion, p.categoria ? `Categoría: ${p.categoria.nombre}.` : '']
            .filter(Boolean)
            .join('\n'),
          metadata: { sku: p.sku, tipo: 'producto' },
        }));
      }),

      // Sedes: dirección, ciudad y horario son justo lo que más preguntan y lo
      // que menos cambia.
      source('sedes', async () => {
        const bodegas = await this.prisma.bodega.findMany({
          where: { activa: true },
          select: { id: true, nombre: true, ciudad: true, direccion: true, esPrincipal: true },
        });
        return bodegas.map((b) => ({
          id: `sede:${b.id}`,
          title: `Sede ${b.nombre}`,
          text: [
            `${b.nombre}${b.esPrincipal ? ' (sede principal)' : ''}.`,
            b.direccion ? `Dirección: ${b.direccion}.` : '',
            b.ciudad ? `Ciudad: ${b.ciudad}.` : '',
          ]
            .filter(Boolean)
            .join(' '),
          metadata: { tipo: 'sede' },
        }));
      }),
    ];
  }

  /**
   * Reindexa. Idempotente y barata de repetir: solo se vectoriza lo que cambió,
   * así que correrla cada noche sobre el catálogo entero cuesta lo que hayan
   * cambiado ese día.
   */
  async reindexar() {
    if (!this.habilitado) {
      this.logger.warn('Sin OPENAI_API_KEY: no se puede vectorizar el conocimiento.');
      return null;
    }
    const ingestor = new KnowledgeIngestor({
      sources: this.fuentes(),
      store: this,
      embed: this.embed,
      logger: {
        log: (m) => this.logger.log(m),
        warn: (m) => this.logger.warn(m),
        error: (m) => this.logger.error(m),
      },
    });
    const resultado = await ingestor.run();
    // El índice de búsqueda vive en memoria: sin esto, la siguiente pregunta
    // seguiría contestando con lo viejo hasta que caduque el TTL.
    this.proveedor?.invalidate();
    return resultado;
  }

  // ─────────────────────────────────────────────── KnowledgeStore (Prisma)
  async listIndexed(): Promise<IndexedDocument[]> {
    const docs = await this.prisma.conocimientoDocumento.findMany({ select: { id: true, hash: true } });
    return docs;
  }

  async replace(
    doc: { id: string; title: string; hash: string; source: string; metadata?: Record<string, unknown> },
    chunks: Array<{ ordinal: number; content: string; embedding: number[] }>,
  ): Promise<void> {
    // En una transacción: un documento a medio reindexar dejaría al agente
    // citando la mitad vieja y la mitad nueva de la misma política.
    await this.prisma.$transaction(async (tx) => {
      await tx.conocimientoDocumento.upsert({
        where: { id: doc.id },
        create: {
          id: doc.id,
          fuente: doc.source,
          titulo: doc.title,
          hash: doc.hash,
          metadata: (doc.metadata ?? {}) as object,
        },
        update: {
          titulo: doc.title,
          hash: doc.hash,
          metadata: (doc.metadata ?? {}) as object,
          actualizadoEn: new Date(),
        },
      });
      await tx.conocimientoFragmento.deleteMany({ where: { documentoId: doc.id } });
      await tx.conocimientoFragmento.createMany({
        data: chunks.map((c) => ({
          documentoId: doc.id,
          ordinal: c.ordinal,
          contenido: c.content,
          embedding: c.embedding,
        })),
      });
    });
  }

  async remove(ids: string[]): Promise<void> {
    if (!ids.length) return;
    // Los fragmentos caen por la clave foránea en cascada.
    await this.prisma.conocimientoDocumento.deleteMany({ where: { id: { in: ids } } });
  }

  async loadChunks(): Promise<StoredChunk[]> {
    const fragmentos = await this.prisma.conocimientoFragmento.findMany({
      include: { documento: { select: { titulo: true, fuente: true, metadata: true } } },
    });
    return fragmentos.map((f) => ({
      id: f.id,
      content: f.contenido,
      embedding: f.embedding,
      // El título viaja en los metadatos porque el motor lo usa para CITAR la
      // fuente en la respuesta, que es lo que la hace auditable.
      metadata: { title: f.documento.titulo, fuente: f.documento.fuente, ...(f.documento.metadata as object) },
    }));
  }
}
