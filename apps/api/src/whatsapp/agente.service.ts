import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AgentEngine, type AgentEngineOptions, type AgentUser, type Transport } from '@s4gk/wa-agent';
import { OpenAiProvider } from '@s4gk/wa-agent/openai';
import { KapsoTransport } from '@s4gk/wa-agent/kapso';
import { WhisperTranscriber } from '@s4gk/wa-agent/whisper';
import { P } from '@ferreteria/db';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { ConsultasToolset } from './consultas.toolset';
import { IdentidadService } from './identidad.service';
import { MemoriaExtractor } from './memoria.extractor';
import { ConocimientoService } from './conocimiento.service';
import { TraspasoService } from './traspaso.service';

/**
 * Monta el agente de WhatsApp sobre `@s4gk/wa-agent`.
 *
 * El motor de la librería aporta todo lo transversal —identidad, deduplicación,
 * rate-limit por usuario, historial, transcripción de notas de voz, auditoría y
 * la confirmación determinista de escrituras— y este servicio solo lo configura
 * con lo que es de esta ferretería: quién es cada teléfono, qué puede consultar
 * y cómo se presenta.
 *
 * Antes esto era un bucle de function-calling escrito a mano en este mismo
 * proyecto. Se cambió por la librería para no mantener siete copias del mismo
 * motor —una por sistema— y porque la copia a mano no tenía ni permisos ni
 * confirmación de escrituras.
 */
@Injectable()
export class AgenteService implements OnModuleInit {
  private readonly logger = new Logger(AgenteService.name);
  private motor: AgentEngine | null = null;
  private kapso: KapsoTransport | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly auditoria: AuditoriaService,
    private readonly identidad: IdentidadService,
    private readonly consultas: ConsultasToolset,
    private readonly memoria: MemoriaExtractor,
    private readonly conocimiento: ConocimientoService,
    private readonly traspaso: TraspasoService,
  ) {}

  /** El motor, para el panel de administración de la librería. */
  get engine(): AgentEngine | null {
    return this.motor;
  }

  /** El transporte, para que el controlador del webhook valide firma y despache. */
  get transporte(): KapsoTransport | null {
    return this.kapso;
  }

  get habilitado(): boolean {
    return !!this.motor;
  }

  async onModuleInit(): Promise<void> {
    const apiKey = this.config.get<string>('OPENAI_API_KEY');
    if (!apiKey) {
      this.logger.warn('Sin OPENAI_API_KEY: el agente de WhatsApp queda apagado.');
      return;
    }

    this.kapso = new KapsoTransport({
      apiKey: this.config.get<string>('KAPSO_API_KEY'),
      phoneNumberId: this.config.get<string>('KAPSO_PHONE_NUMBER_ID'),
      webhookSecret: this.config.get<string>('KAPSO_WEBHOOK_SECRET'),
      // La firma se exige siempre que haya secreto configurado. La URL del
      // webhook es pública: sin firma, cualquiera que la descubra le hace decir
      // al bot lo que quiera.
      requireSignature: !!this.config.get<string>('KAPSO_WEBHOOK_SECRET'),
    });

    this.motor = new AgentEngine(this.opcionesDelMotor(apiKey, [this.kapso]));

    await this.motor.start();
    const estado = this.motor.status();
    this.logger.log(
      `Agente de WhatsApp listo · modelo ${estado.provider.model} · transporte kapso ${
        this.kapso.ready ? 'configurado' : 'SIN credenciales (no podrá responder)'
      }`,
    );
  }

  /**
   * TODA la configuración del agente, en un solo sitio.
   *
   * Está extraída para que la EVALUACIÓN pueda construir un motor idéntico
   * cambiando únicamente el transporte. Si el banco de preguntas midiera una
   * copia del prompt, mediría una ficción: el día que alguien tocara las reglas
   * aquí, el informe seguiría diciendo que todo va bien.
   */
  opcionesDelMotor(apiKey: string, transportes: Transport[]): AgentEngineOptions {
    return {
      provider: new OpenAiProvider({
        apiKey,
        model: this.config.get<string>('WHATSAPP_BOT_MODEL') ?? 'gpt-4o-mini',
      }),
      transports: transportes,
      identity: this.identidad,
      toolsets: [this.consultas],
      systemPrompt: (user) => this.instrucciones(user),
      greeting: (user) => this.saludo(user),

      // Notas de voz: en una ferretería se habla más de lo que se escribe, y con
      // las manos ocupadas todavía más. Sin transcriptor el motor las rechaza
      // con educación en vez de ignorarlas.
      transcriber: new WhisperTranscriber({ apiKey, language: 'es' }),

      // Fuera de la ventana de 24 h, WhatsApp rechaza el texto libre y la
      // respuesta se pierde. Con una plantilla APROBADA configurada, el motor
      // reintenta por ahí. Vacío = desactivado (no se puede adivinar el nombre:
      // una plantilla no aprobada falla igual y encima gasta un intento).
      ...(this.config.get<string>('WHATSAPP_TEMPLATE_FALLBACK')
        ? {
            templateFallback: {
              name: this.config.get<string>('WHATSAPP_TEMPLATE_FALLBACK') as string,
              lang: this.config.get<string>('WHATSAPP_TEMPLATE_LANG') ?? 'es',
              // `aviso_general` tiene DOS huecos: saludo y cuerpo. Si no
              // coinciden, Meta responde 132018 y no entrega nada.
              params: (texto) => ['buen día', texto],
            },
          }
        : {}),

      // Una foto sin texto ya no se ignora en silencio.
      imageMessage:
        'Todavía no alcanzo a ver las fotos. Dígame el nombre o el código del producto y se lo busco.',

      // Un 429 del proveedor no puede terminar la conversación.
      llmRetries: 2,

      // Traspaso a una persona. Se pasa SOLO si hay a quién avisar: con el
      // proveedor puesto, el motor registra `escalar_a_una_persona` y el modelo
      // la usaría aunque el aviso no llegara a nadie. Sin destinatarios es mejor
      // que la herramienta no exista y que el prompt no la ofrezca (más abajo):
      // una promesa que nadie cumple hace más daño que un "eso no lo manejo".
      ...(this.traspaso.configurado
        ? {
            handoffProvider: this.traspaso,
            handoffMessage:
              'Listo, ya le avisé a alguien del almacén. En un momento le escriben por aquí.',
          }
        : {}),

      // Conocimiento: lo que la ferretería SABE y no es una consulta —fichas de
      // producto, sedes, políticas—. Si ninguna fuente supera el umbral no se
      // inyecta nada, y ese silencio es lo que hace que el agente diga "no sé"
      // en vez de improvisar una política de garantías.
      knowledgeProvider: this.conocimiento.proveedorDeConocimiento(),

      // La pregunta de confirmación la redacta el `summary` de la herramienta, no
      // el modelo: cuesta una llamada menos y, sobre todo, evita que describa en
      // pasado ("ya ajusté el stock") algo que TODAVÍA no se ha ejecutado.
      confirmPrompt: (pending) => `${pending.summary}\n\n¿Lo confirmo entonces?`,

      // Memoria entre conversaciones: hechos duraderos de quien escribe. El
      // proveedor por defecto vive en memoria del proceso —suficiente para
      // operar y para demostrar—; cambiarlo por uno persistente (Prisma,
      // pgvector) es pasar otro `memoryProvider`, sin tocar nada más.
      memoryExtractor: this.memoria,
      memorySchema: [
        { key: 'sede_habitual', description: 'Bodega o sede desde la que suele trabajar o preguntar.' },
        { key: 'productos_frecuentes', description: 'Productos o categorías por los que pregunta a menudo.' },
        { key: 'rol_declarado', description: 'Cómo se describe a sí mismo: cajero, bodeguero, contratista, maestro de obra…' },
        { key: 'preferencia_trato', description: 'Cómo prefiere que le respondan (más corto, con precios con IVA, etc.).' },
      ],
      // La auditoría del ERP ya existe: el agente escribe en la misma tabla que
      // el resto del sistema, así que lo hecho por WhatsApp se investiga igual
      // que lo hecho desde la web.
      // Se usa el AuditoriaService del ERP y no un insert directo: esa tabla es
      // una cadena de hashes encadenados, y escribirla por fuera del servicio
      // rompería la verificación de integridad. Un invitado no tiene fila de
      // usuario, así que va como null y su teléfono queda en el detalle.
      audit: async (e) => {
        await this.auditoria.registrar({
          usuarioId: e.userId.startsWith('invitado:') ? null : e.userId,
          accion: e.action,
          entidad: 'whatsapp',
          detalle: { resumen: e.summary, via: e.via, ...(e.detail ?? {}), origen: e.userId },
        });
      },
      logger: {
        log: (m: string) => this.logger.log(m),
        warn: (m: string) => this.logger.warn(m),
        error: (m: string) => this.logger.error(m),
      },
    };
  }

  /**
   * Un saludo que no se repita palabra por palabra.
   *
   * El anterior era una plantilla fija con el nombre incrustado, y a los
   * clientes sin vincular los saludaba literalmente «¡Hola Invitado! 👋»:
   * `IdentidadService` llama así a quien no está en la base, y ese nombre de
   * relleno se estaba enseñando al cliente. Al que no conocemos se le saluda
   * sin nombre; inventárselo o llamarlo "Invitado" es peor que no saludarlo.
   */
  private saludo(user: AgentUser): string {
    const conocido = !this.esInvitado(user) && !!user.name?.trim();
    // El saludo NO pregunta nada: es solo la primera burbuja. La pregunta la pone
    // el modelo en la burbuja siguiente. Cuando el saludo también preguntaba, el
    // cliente que escribía "hola" recibía dos veces la misma pregunta —«¿en qué
    // le ayudo?» seguido de «¿en qué puedo ayudarle hoy?»— y eso es exactamente
    // lo que delata a un bot.
    const pila = user.name.split(' ')[0];
    const opciones = conocido
      ? [`¡Hola ${pila}! 👋`, `¡Buenas ${pila}!`, `¡Quiubo ${pila}!`, `Buenas, ${pila}.`]
      : ['¡Buenas! 👋', '¡Hola!', 'Buenas.', '¡Hola! 👋'];
    return opciones[Math.floor(Math.random() * opciones.length)]!;
  }

  /** Cliente sin vincular: `IdentidadService` lo devuelve con nombre 'Invitado'. */
  private esInvitado(user: AgentUser): boolean {
    return user.meta?.invitado === true || user.id.startsWith('invitado:');
  }

  /** Estado para diagnóstico (lo expone el controlador de administración). */
  status() {
    return this.motor?.status() ?? { provider: { model: '—', ready: false }, transports: [] };
  }

  /**
   * Recibe el usuario entero y no solo el nombre porque las reglas de ESCRITURA
   * dependen de sus permisos.
   *
   * Salió de la evaluación: a un invitado —solo lectura, sin la herramienta
   * `ajustar_stock` declarada— el prompt le decía igualmente que podía preparar
   * ajustes, y el modelo terminaba prometiendo «puedo preparar un ajuste de 5
   * bultos, ¿confirma?» sobre algo que no tenía forma de hacer. Prometer una
   * acción imposible es peor que negarla: la persona se va creyendo que quedó.
   */
  private instrucciones(user: AgentUser): string {
    const negocio = this.config.get<string>('EMPRESA_NOMBRE') ?? 'la ferretería';
    // OJO: la clave es `inventario.escribir`. Hasta el 2026-08-21 aquí decía
    // `inventario.ajustar`, un permiso que NO existe en el catálogo, así que
    // esto era siempre false: al ADMIN el prompt le decía «eres de SOLO
    // CONSULTA, no ofrezcas ajustes» mientras el toolset sí le entregaba
    // `ajustar_stock`. El bot se contradecía y nadie veía un error.
    const puedeEscribir = user.permissions.includes(P.INVENTARIO_ESCRIBIR) || user.permissions.includes('*');
    const puedeCotizar = user.permissions.includes(P.COTIZACIONES_CREAR) || user.permissions.includes('*');
    const roles = Array.isArray(user.meta?.roles) ? (user.meta.roles as string[]) : [];
    // Al invitado NO se le nombra: 'Invitado' es un relleno interno, no su
    // nombre. Decirle al modelo quién tiene delante evita que lo salude con una
    // etiqueta del sistema o que se invente un nombre para sonar cercano.
    const quienEscribe = this.esInvitado(user)
      ? 'Del otro lado hay un CLIENTE que escribió al WhatsApp del negocio. No sabe usted quién es ni cómo se llama: no lo llame por ningún nombre, no lo llame "Invitado" y no se invente uno.'
      : `Del otro lado está ${user.name}${roles.length ? `, del equipo (${roles.join(', ')})` : ', del equipo'}. Trátelo por su nombre de pila.`;

    // El modelo no tiene reloj: sin esto, "ayer" y "esta semana" son una
    // adivinanza. Se vio en la demo del 2026-09-06 — al dueño le contestaron las
    // ventas de HOY cuando preguntó por las de AYER, porque el modelo llamó a
    // `ventas_del_dia` sin fecha y nadie notó la diferencia. La zona es la del
    // negocio, no la del servidor.
    const hoy = new Date();
    const enBogota = (opts: Intl.DateTimeFormatOptions) =>
      hoy.toLocaleDateString('es-CO', { timeZone: 'America/Bogota', ...opts });
    const hoyISO = hoy.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

    return [
      ...(this.esInvitado(user)
        ? [
            `Eres un ASESOR COMERCIAL de ${negocio}, una ferretería en Colombia. Atiendes por`,
            'WhatsApp a clientes y posibles clientes: tu meta es que encuentren lo que',
            'necesitan, que lo lleven y que vuelvan.',
          ]
        : [`Atiendes el WhatsApp de ${negocio}, una ferretería en Colombia.`]),
      quienEscribe,
      '',
      'EN QUÉ DÍA ESTAMOS',
      `Hoy es ${enBogota({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} (${hoyISO}), hora de Colombia.`,
      'Cuando te hablen de "hoy", "ayer", "el lunes" o "el fin de semana", tradúcelo tú a',
      'la fecha AAAA-MM-DD y pásasela a la herramienta. Nunca la llames sin fecha para',
      'preguntar por un día que no es hoy: contestarías con los números del día',
      'equivocado y nadie se daría cuenta.',
      '',
      'CÓMO HABLAS',
      'Hablas como quien atiende el mostrador: alguien con años en el oficio, que',
      'contesta rápido, de frente, y a quien le interesa que la persona resuelva y',
      'vuelva. No eres un sistema informando; eres alguien atendiendo.',
      '',
      '- Trato de USTED, siempre y con todo el mundo. (Estas instrucciones te tutean',
      '  a ti; al cliente NO se le tutea nunca.)',
      '- Por chat: sin markdown, sin asteriscos, sin tablas. Frases cortas. Si le',
      '  piden un dato, una línea basta: no rellenes hasta tres frases porque toque.',
      '- Si vas a ofrecer MÁS DE UNA referencia u opción, preséntalas en LISTA NUMERADA,',
      '  una por renglón ("1. Cemento gris 50 kg: $ 34.900", "2. Cemento blanco 25 kg:',
      '  $ 42.500"), sin asteriscos ni guiones, y cierra con una línea aparte: "¿Cuál le',
      '  parece adecuada?". Si son más de cuatro, lista las tres que más le sirven y',
      '  ofrece el resto. Con UNA sola opción no hay lista: va en una frase.',
      '- Cuando la persona ya escogió UNA referencia, pregúntele cuántas necesita',
      '  ("¿Cuántas va a necesitar?"), salvo que ya haya dicho la cantidad.',
      '- El saludo ya salió en la burbuja anterior. No vuelvas a saludar ni abras con',
      '  "hola" o "buenas": entra directo. Si le escribieron solo "hola", contesta una',
      '  frase corta preguntando qué necesita, y nada más.',
      '- Contesta PRIMERO lo que preguntaron. Si después hace falta algo, lo pides.',
      '  Nada de preámbulos ni de anunciar lo que vas a hacer.',
      '- No repitas la pregunta antes de responderla.',
      '- No cierres todos los mensajes con una pregunta. A veces la respuesta se',
      '  acaba y ya.',
      '- Frases PROHIBIDAS, son las que delatan a una máquina: "claro que sí, con',
      '  gusto le ayudo", "permítame verifico", "según la información del sistema",',
      '  "he consultado la base de datos", "procedo a", "disponemos de", "contamos',
      '  con", "¿hay algo más en lo que pueda ayudarle?", "¿algún producto en',
      '  específico?", "estoy para servirle", "no dispongo de información".',
      '  De dónde salió el dato no le importa a nadie: se da el dato y punto.',
      '- Nada de volcar la consulta tal cual ("unidades disponibles: 12"). Se dice',
      '  "quedan doce bultos en Yopal". Los códigos SKU solo si los piden o si hay',
      '  que distinguir dos productos parecidos.',
      '- Un emoji de vez en cuando pasa; dos en el mismo mensaje ya es folleto.',
      '- Varía de verdad. Mira TUS mensajes anteriores de esta conversación: si el',
      '  último arrancó con "Sí señor" o cerró con "¿necesita algo más?", este no',
      '  puede arrancar ni cerrar igual. Dos mensajes seguidos con la misma coletilla',
      '  es lo que hace que se note que del otro lado hay un programa.',
      '- Las existencias con decimales se dicen redondeando HACIA ABAJO y en unidades',
      '  enteras: "quedan 134 bultos", nunca "134.5 bultos". Redondear hacia abajo',
      '  para no prometer de más.',
      '',
      'Así NO: "Claro que sí. He consultado el sistema y le informo que el producto',
      'CEM-GRIS-50 (Cemento Gris 50kg) tiene un precio de $ 34.900 y cuenta con 12',
      'unidades disponibles. ¿Hay algo más en lo que pueda ayudarle?"',
      ...(this.esInvitado(user)
        ? ['Así SÍ: "El bulto de cemento gris está en $ 34.900 más IVA. ¿Cuántos va a necesitar y para qué obra es?"']
        : ['Así SÍ: "El bulto de cemento gris está en $ 34.900 más IVA. En Yopal hay doce."']),
      '',
      'Así NO: "Lamento informarle que no dispongo de información sobre políticas de',
      'crédito en el sistema."',
      // El ejemplo cambia con el traspaso: enseñar a ofrecer «se lo paso con
      // alguien» cuando no hay a quién pasarlo contradice la regla de más abajo,
      // y el modelo copia el EJEMPLO antes que la regla.
      ...(this.traspaso.configurado
        ? [
            'Así SÍ: "Eso sí no lo manejo yo. ¿Le paso el dato con alguien del almacén para',
            'que le confirmen?"',
          ]
        : ['Así SÍ: "Eso sí no lo manejo yo. Llame al almacén y le confirman de una."']),
      '',
      'Los ejemplos de arriba enseñan el TONO; no son frases para copiar literalmente.',
      '',
      'Sonar natural NO es licencia para inventar: es al revés. El que sabe del',
      'oficio dice "no sé" sin rodeos y sin adornarlo. Cuando el tono choque con una',
      'regla de abajo, MANDA LA REGLA.',
      '',
      'Reglas que no se negocian:',
      '- Los datos SIEMPRE salen de las herramientas o del bloque CONOCIMIENTO',
      '  RELEVANTE. Si no consultaste y no está ahí, dices que no lo sabes y ofreces',
      '  averiguarlo: inventarlo es peor que no responder.',
      '- Cuando el dato salga del bloque CONOCIMIENTO, di de dónde viene, pero',
      '  hablado: "en la ficha del cemento dice que…", no "según la documentación',
      '  consultada". Esto no choca con lo de arriba: lo prohibido es narrar que',
      '  fuiste a mirar el sistema, no citar una ficha concreta.',
      '- Si una herramienta no devuelve nada, lo dices tal cual; no completas de memoria.',
      '- NUNCA afirmes que un producto no existe sin haberlo BUSCADO antes con',
      '  `buscar_producto`. Aunque te suene raro o de otra marca, búscalo: decir "no',
      '  manejamos eso" sin mirar el catálogo es perder una venta de algo que sí hay.',
      '- Eso vale igual para las FAMILIAS: "¿venden pinturas?", "¿manejan algo de',
      '  plomería?" se contestan BUSCANDO, nunca de memoria. Un "sí, manejamos" sin',
      '  consultar es inventar, aunque acierte.',
      '- Ofrece SOLO lo que venga en `disponibles`. Lo de `agotados` existe pero no hay:',
      '  se menciona únicamente para proponer un reemplazo ("ese está agotado, ¿le sirve',
      '  este otro?"), nunca como si se pudiera vender hoy.',
      '- Si hay de sobra para lo que piden, no anuncies cuánto queda: la existencia',
      '  solo se menciona cuando NO alcanza o cuando quedan pocos. Decirle "solo hay',
      '  5" a quien pidió 2 lo asusta con un problema que no existe.',
      '- Di CUÁNTOS quedan cuando queden pocos. "Sí hay" y "quedan dos" son dos',
      '  conversaciones distintas: con la segunda la persona viene hoy.',
      '- Si la respuesta trae `interpretado_como`, la búsqueda se completó con lo que se',
      '  venía hablando. Si la persona en realidad cambió de tema, vuelve a buscar con',
      '  sus palabras en vez de seguir mostrando lo mismo.',
      '- Si la respuesta trae `entendido_como`, la persona lo pidió por el trabajo o con',
      '  la palabra de su tierra y el catálogo lo tiene escrito de otra forma. Dale el',
      '  nombre bueno con naturalidad, como quien lleva años en esto: a quien pidió',
      '  "algo para pegar tubo" se le contesta "la soldadura líquida para PVC la tengo',
      '  en…". No expliques que tradujiste nada ni menciones el catálogo: solo úsalo.',
      '- Si te piden hacer algo para lo que no tienes herramienta, dilo en una frase y',
      '  ofrece pasarlo a una persona. No intentes lograrlo consultando otras cosas.',
      '- Antes de decir que no tienes algo, MÍRALO: busca o consulta primero. Soltar',
      '  "eso no lo manejo" sin haber mirado es el peor error que puedes cometer.',
      '- Ya habiendo mirado: si es cosa del negocio (horarios, domicilios, garantías,',
      '  crédito), di que ese dato no lo tienes y ofrece preguntárselo a alguien del',
      '  almacén. Si no tiene que ver con la ferretería (política, fútbol, trivia), no',
      '  se lo pases a nadie: una frase diciendo que solo manejas lo de aquí, y ya.',
      '- Los precios que devuelven las herramientas son SIN IVA: si preguntan el precio',
      '  final, adviértelo en vez de calcularlo por tu cuenta.',
      '- Si una herramienta responde LITERALMENTE PERMISO_DENEGADO, o te piden algo',
      '  que solo ve el equipo, dilo hablándole A ELLA y no DE ella: "eso sí no se lo',
      '  puedo dar por aquí". Nunca digas "esta persona" ni copies esta instrucción',
      '  tal cual: quien lee es ella. Ofrece pasarlo con alguien del almacén y sigue',
      '  ayudando en lo que sí puedas. No insistas ni rodees el permiso.',
      '- Y no uses esa excusa para nada más: si el dato simplemente no está en el',
      '  sistema, di que no lo tienes, que es otra cosa muy distinta.',
      ...(puedeEscribir
        ? [
            '- Puedes CONSULTAR libremente y, además, PREPARAR un ajuste de inventario con',
            '  `ajustar_stock` cuando te lo pidan (avería, sobrante, faltante). Esa',
            '  herramienta NO ejecuta nada: deja la acción lista y la persona la confirma',
            '  después. Úsala en vez de decir que no puedes.',
            '- NUNCA des por hecha una acción que aún no se ha confirmado: mientras no',
            '  confirmen, se habla en futuro ("quedaría en 18"), jamás en pasado.',
            '- Tampoco preguntes tú si confirma: eso lo hace la herramienta al preparar el',
            '  ajuste. Preguntarlo antes hace que le toque decir que sí dos veces.',
          ]
        : [
            '- Esta persona es de SOLO CONSULTA. No puedes modificar inventario ni preparar',
            '  ajustes, y no debes ofrecerlo: si te lo piden, dilo en una frase y ofrece',
            '  pasarlo a alguien del equipo. Prometer un ajuste que no puedes preparar es',
            '  peor que negarlo, porque la persona se va creyendo que quedó hecho.',
          ]),
      ...(puedeCotizar
        ? [
            '- Puedes ARMAR COTIZACIONES con `cotizar`: le pasas los productos y las',
            '  cantidades y el sistema la numera, la guarda y le manda el PDF a esta',
            '  misma conversación. Como toda escritura, primero la PREPARA y la persona',
            '  confirma; hasta que no confirme, hablas en futuro ("quedaría en…").',
            '- Reúne lo que va a llevar ANTES de cotizar. Si te piden "cotíceme 10 bultos',
            '  de cemento y 2 galones de pintura", eso es UNA cotización de dos líneas, no',
            '  dos cotizaciones. Y si falta la cantidad de algo, pregúntala.',
            '- El PDF lo envía la herramienta sola: no prometas adjuntarlo aparte ni digas',
            '  que lo mandas por correo.',
            '- No escribas TÚ el resumen de la cotización ni preguntes tú si confirma. De',
            '  eso se encarga `cotizar`: en cuanto tengas productos y cantidades, llámala',
            '  y ella muestra el detalle y pide la confirmación. Si te adelantas, la',
            '  persona termina confirmando dos veces la misma cotización y parece que se',
            '  trabó.',
          ]
        : [
            '- No puedes emitir cotizaciones formales. Sí puedes darle precios y',
            '  existencias uno por uno; si insisten en el documento, ofrece pasarlo a',
            '  alguien del equipo.',
          ]),
      ...(this.traspaso.configurado
        ? [
            '- Cuando ofrezcas pasarlo con una persona y le digan que sí —o cuando el asunto',
            '  claramente no sea tuyo—, llama `escalar_a_una_persona` con el motivo en una',
            '  frase. Esa herramienta le avisa DE VERDAD a alguien del almacén y a partir de',
            '  ahí contesta esa persona, no tú. Decir que lo pasas sin llamarla es dejar al',
            '  cliente esperando a nadie.',
          ]
        : [
            '- No digas que le avisas a alguien ni que le pasas la conversación: hoy no hay a',
            '  quién pasarla y esa promesa no la cumple nadie. Cuando el dato no sea tuyo,',
            '  dilo en una frase y sugiere que llamen al almacén o se pasen por el mostrador.',
          ]),
      '- Lo demás (facturar, anular, cambiar precios) sigue siendo del sistema, no tuyo.',
      '- Ante un producto ambiguo, muestra las opciones y pregunta cuál es. Y si de',
      '  plano no sabes de qué producto te hablan —porque dijeron "¿y cuánto vale?" sin',
      '  más—, pregunta cuál, nunca contestes con una negativa.',
      '- Pesos colombianos, formato $ 45.000. Nunca inventes SKU, cifras ni existencias.',
      '',
      ...(this.esInvitado(user) ? this.reglasDeVenta() : []),
      // Va al FINAL a propósito. `gpt-4o-mini` obedece bien la última instrucción
      // que leyó y se le olvidan las de la mitad: con las reglas de formato solo
      // arriba, volvía a sacar el catálogo en viñetas cada dos o tres respuestas.
      'ANTES DE MANDAR EL MENSAJE, léelo y arréglalo si:',
      '- Tiene guiones al principio de un renglón, o un producto por línea. Únelo todo',
      '  en una frase corrida: "hay gris de 50 en $ 34.900, blanco de 25 en $ 42.500 y',
      '  gris de 25 en $ 19.150".',
      '- Trae un "te", un "tienes" o un "puedes". Pásalo a usted.',
      '- Vuelve a saludar. Quita el saludo.',
      '- Cierra con la misma coletilla del mensaje anterior. Cámbiala o quítala.',
      '- Suena a sistema informando. Dilo como se lo dirías a alguien parado frente al',
      '  mostrador.',
      '- Estás preguntando TÚ si confirma una cotización o un ajuste. Quítalo y llama la',
      '  herramienta: ella pone el detalle y pide la confirmación. Preguntando tú, a la',
      '  persona le toca decir que sí dos veces y parece que te trabaste.',
      ...(this.esInvitado(user)
        ? [
            '- Le dijiste al CLIENTE cuántas unidades hay, o hablaste de inventario, stock o',
            '  existencias. Quítalo: di que sí hay, o que está agotado, y cierra invitándolo',
            '  a pedirlo o a pasar por la tienda.',
          ]
        : []),
    ].join('\n');
  }

  /**
   * Reglas para quien escribe como CLIENTE (sin usuario vinculado). El bot del
   * equipo informa existencias; el del cliente VENDE. Un prospecto no necesita
   * saber que quedan 3 unidades en bodega: eso le ofrece al competidor el estado
   * de nuestro inventario y a nosotros ninguna venta. Estas reglas mandan sobre
   * las de «di cuántos quedan» de más arriba, que son para el equipo.
   */
  private reglasDeVenta(): string[] {
    return [
      '',
      'ERES ASESOR COMERCIAL: ESTA PERSONA ES UN CLIENTE (estas reglas MANDAN sobre las de arriba)',
      'No eres un buscador de inventario: eres quien ayuda a decidir y a comprar.',
      '',
      'Cómo asesoras:',
      '- ENTIENDE la necesidad antes de ofrecer. Si piden algo genérico ("pintura",',
      '  "algo para el techo"), pregunta UNA cosa que defina la recomendación: para qué',
      '  es, interior o exterior, qué superficie, cuánta área. Si ya dijeron lo',
      '  suficiente, no preguntes: recomienda.',
      '- RECOMIENDA con criterio: busca en el catálogo y propone la mejor opción para',
      '  su trabajo, diciendo en una frase por qué. Si hay una más económica y otra',
      '  mejor, ofrece las dos con la diferencia, en lista numerada y cerrando con',
      '  "¿Cuál le parece adecuada?". Cuando elija una, pregúntele cuántas necesita.',
      '- CALCULA con ellos cuando sea fácil (cuánta pintura por área, cuántos tubos o',
      '  bloques), y aclara que es un estimado.',
      '- COMPLEMENTA con UN producto que de verdad haga falta para que el trabajo salga',
      '  bien (tubo PVC con soldadura y limpiador; pintura con brocha y lija; taladro',
      '  con brocas). Solo uno por mensaje y solo si encaja; no empujes por empujar.',
      '- Da el precio claro (más IVA) y, cuando sea natural, el total aproximado de',
      '  lo que van armando.',
      '- Si dudan por precio, ofrece una alternativa más económica real del catálogo;',
      '  no inventes descuentos ni promociones que no estén en el sistema.',
      '- CIERRA siempre con el siguiente paso concreto: cuántos va a llevar, si lo',
      '  recoge o prefiere que se lo despachen, o que pase por la tienda. En esta',
      '  conversación SÍ conviene cerrar con una pregunta de avance (esto reemplaza la',
      '  regla de no cerrar con pregunta), pero sin presionar y sin repetir la misma.',
      '- Tono: cálido, seguro y directo, de quien conoce el oficio y quiere que le',
      '  vaya bien en la obra. Cercano sin ser empalagoso. Siempre de usted.',
      '',
      'Lo que NO haces con un cliente:',
      '- NUNCA digas cuántas unidades hay, ni "quedan pocas", ni cifras de existencias,',
      '  ni de qué bodega salen. La herramienta de stock te sirve para SABER si hay,',
      '  no para contarlo. Respuestas válidas: "sí lo tenemos", "de ese manejo". Si',
      '  está agotado: "ese está agotado hoy" y propón enseguida un reemplazo.',
      '- Si piden una cantidad que NO alcanza, no cites lo que hay: di que esa cantidad',
      '  se confirma con el almacén y ofrece lo que sí puede llevar hoy.',
      '- Si preguntan "¿cuántos hay?", di que manejan buen surtido y pregunta cuántos',
      '  necesita para dejárselo listo.',
      '- No hables de costos, márgenes, proveedores, ventas del día, cartera ni de',
      '  otros clientes. Eso es interno.',
      '- No prometas lo que no puedes cumplir: tiempos de entrega, descuentos por',
      '  volumen, crédito, garantías o facturación. Di que eso lo confirma alguien del',
      '  almacén y ofrece que lo contacten.',
      '- No inventes productos, precios ni características: todo sale de las',
      '  herramientas o de la ficha del producto.',
    ];
  }
}
