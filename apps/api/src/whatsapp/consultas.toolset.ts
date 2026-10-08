import { Injectable, Logger } from '@nestjs/common';
import { PERMISSION_DENIED, type ToolContext, type Toolset } from '@s4gk/wa-agent';
import { P as PERM } from '@ferreteria/db';
import { PrismaService } from '../prisma/prisma.service';
import { InventarioService } from '../inventario/inventario.service';
import { CotizacionesService } from '../cotizaciones/cotizaciones.service';
import {
  esSinonimoDeFamilia,
  familiasSugeridas,
  nombresDeFamilia,
  normalizar,
  patronesDeTermino,
  terminosDeBusqueda,
  traducirJerga,
  terminosDiscriminantes,
} from './sinonimos.util';

/**
 * Toolset de consultas del ERP para el agente de WhatsApp (`@s4gk/wa-agent`).
 *
 * El motor de la librería aporta el ciclo completo —identidad, deduplicación,
 * rate-limit, historial, confirmación de escrituras, auditoría—; este archivo
 * aporta lo ÚNICO que la librería no puede saber: qué sabe hacer una ferretería.
 *
 * Cada herramienta exige el mismo permiso RBAC que su pantalla equivalente en el
 * ERP: quien por WhatsApp pregunta la cartera es porque en el sistema también
 * puede verla. El bot no es una puerta lateral.
 *
 * Casi todas son de LECTURA. La única escritura —`ajustar_stock`— sigue el patrón
 * de la librería: la herramienta PREPARA (`ctx.preparePending`), el usuario
 * confirma con un "sí" que interpreta un parser determinista, y el motor
 * RE-EJECUTA la herramienta re-validando el permiso. El modelo nunca decide si
 * algo se ejecuta; solo propone y redacta.
 */

const pesos = (v: unknown) => `$ ${Math.round(Number(v ?? 0)).toLocaleString('es-CO')}`;
const num = (v: unknown) => Number(v ?? 0);

/**
 * Permisos que exige cada área, tomados del catálogo RBAC (`@ferreteria/db`).
 * Se mapean a nombres cortos porque es como se leen aquí abajo, pero las claves
 * ya no se escriben a mano: un permiso mal tecleado dejaba de existir sin que
 * nada fallara (le pasó a `inventario.ajustar` en el prompt del agente).
 */
const P = {
  inventario: PERM.INVENTARIO_LEER,
  inventarioEscribir: PERM.INVENTARIO_ESCRIBIR,
  reportes: PERM.REPORTES_LEER,
  cartera: PERM.CARTERA_GESTIONAR,
  cotizaciones: PERM.COTIZACIONES_CREAR,
} as const;

/**
 * Tope de líneas por cotización pedida por chat. Existe por quien escribe desde
 * la calle: una cotización es la única escritura que puede provocar alguien sin
 * vincular, y sin tope son filas ilimitadas en la base a coste cero para él.
 */
const MAX_LINEAS_COTIZACION = 15;

@Injectable()
export class ConsultasToolset implements Toolset {
  private readonly logger = new Logger(ConsultasToolset.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventario: InventarioService,
    private readonly cotizaciones: CotizacionesService,
  ) {}

  /**
   * Las definiciones dependen del usuario: al que no puede ver cartera NO se le
   * ofrece la herramienta. Es mejor que ofrecerla y negarla — el modelo no la
   * menciona, no la intenta, y no hay que explicarle al cliente por qué no.
   */
  definitions(ctx: ToolContext) {
    // COMPATIBILIDAD con @s4gk/wa-agent <= 1.2.0: el motor construye su enrutador
    // nombre→toolset sondeando este método con un usuario VACÍO. Si aquí se filtra
    // por permisos, ese sondeo devuelve cero, el enrutador queda vacío y las
    // llamadas del modelo no las ejecuta nadie —sin ningún error visible—. En el
    // sondeo se declaran TODAS; el filtro real sigue aplicándose con el usuario
    // de verdad, y `execute` vuelve a comprobar el permiso de todas formas.
    // Corregido en la librería a partir de 1.2.1; esto puede quitarse cuando
    // todos los despliegues estén en esa versión.
    const esSondeo = !ctx.user.id && !ctx.user.permissions.length;
    const puede = (permiso: string) => esSondeo || ctx.can(permiso);
    const defs = [];

    if (puede(P.inventario)) {
      defs.push(
        {
          name: 'buscar_producto',
          description:
            'Busca en el catálogo. Úsala SIEMPRE antes de decir que algo no se maneja, aunque la palabra suene rara: entiende el oficio ("plomería", "eléctricos"), el plural y la medida. Devuelve dos listas: `disponibles` (lo que hay) y `agotados` (existe pero no hay).',
          input_schema: {
            type: 'object',
            properties: {
              texto: {
                type: 'string',
                description:
                  'Lo que dijo la persona, TAL CUAL: "pulidora", "algo de plomería", "el de 1/2", "7702…". No la traduzcas ni le quites palabras.',
              },
            },
            required: ['texto'],
          },
        },
        {
          name: 'consultar_stock',
          description:
            'Existencias de un producto desglosadas por bodega/sede. Para "¿hay?", "¿cuántos quedan?" o en qué sede está.',
          input_schema: {
            type: 'object',
            properties: {
              texto: { type: 'string', description: 'Nombre o SKU del producto.' },
              bodega: { type: 'string', description: 'Opcional: nombre o código de una sede concreta.' },
            },
            required: ['texto'],
          },
        },
        {
          name: 'consultar_precio',
          description:
            'Precio de un producto en todas las listas (General, Mayorista, Contratista…). Para cuánto vale algo o el precio de mayorista.',
          input_schema: {
            type: 'object',
            properties: { texto: { type: 'string', description: 'Nombre o SKU del producto.' } },
            required: ['texto'],
          },
        },
        {
          name: 'productos_bajo_minimo',
          description:
            'Productos por debajo del stock mínimo: lo que hay que reponer. Para preguntas de reposición o "¿qué se está acabando?".',
          input_schema: {
            type: 'object',
            properties: { limite: { type: 'number', description: 'Cuántos devolver (por defecto 15).' } },
          },
        },
        {
          name: 'listar_bodegas',
          description: 'Sedes/bodegas activas de la ferretería, con ciudad y dirección.',
          input_schema: { type: 'object', properties: {} },
        },
      );
    }

    if (puede(P.reportes)) {
      defs.push({
        name: 'ventas_del_dia',
        description:
          'Resumen de facturación de un día: total vendido, número de facturas, ticket promedio y desglose por sede. Sin fecha, hoy.',
        input_schema: {
          type: 'object',
          properties: { fecha: { type: 'string', description: 'Fecha AAAA-MM-DD. Opcional.' } },
        },
      });
    }

    if (puede(P.cotizaciones)) {
      defs.push({
        name: 'cotizar',
        description:
          'PREPARA una cotización con varios productos y, al confirmarla, la guarda con su número y ENVÍA el PDF a esta conversación. NO ejecuta nada hasta que la persona confirme. Una sola llamada con TODOS los productos que pidió: no la partas en varias. ' +
          // Lo de no adelantarse va AQUÍ y no solo en el prompt: el modelo lee
          // esta descripción justo cuando decide, y ahí es donde se le quitan las
          // ganas de redactar él el resumen. Cuando se adelanta, la persona
          // termina diciendo que sí dos veces y la conversación parece trabada.
          'ELLA arma el resumen con precios y pide la confirmación: no escribas tú el detalle ni preguntes tú si confirma. Tampoco consultes precios ni existencias antes —los resuelve la herramienta—: en cuanto tengas los productos y las cantidades, llámala.',
        input_schema: {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              description: 'Los productos que va a llevar, con su cantidad.',
              items: {
                type: 'object',
                properties: {
                  producto: { type: 'string', description: 'Nombre o SKU, tal como lo dijo la persona.' },
                  cantidad: { type: 'number', description: 'Cuántas unidades. Si no la dijo, pregúntala antes de llamar.' },
                },
                required: ['producto', 'cantidad'],
              },
            },
            cliente: {
              type: 'string',
              description:
                'Opcional: nombre o documento de un cliente YA registrado, para que salga en el PDF. Si no, va como consumidor final.',
            },
          },
          required: ['items'],
        },
      });
    }

    if (puede(P.inventarioEscribir)) {
      defs.push({
        name: 'ajustar_stock',
        description:
          'PREPARA un ajuste manual de inventario (entrada o salida) sobre una bodega. NO ejecuta nada: el usuario debe confirmar después. Úsala para averías, sobrantes, faltantes o correcciones de conteo. ' +
          'La confirmación la pide ELLA con el resumen ya armado; no la pidas tú antes de llamarla.',
        input_schema: {
          type: 'object',
          properties: {
            producto: { type: 'string', description: 'Nombre o SKU del producto.' },
            bodega: { type: 'string', description: 'Nombre o código de la bodega/sede.' },
            cantidad: { type: 'number', description: 'Cantidad a ajustar, siempre positiva.' },
            signo: {
              type: 'string',
              enum: ['POSITIVO', 'NEGATIVO'],
              description: 'POSITIVO suma existencias, NEGATIVO las descuenta.',
            },
            motivo: { type: 'string', description: 'Por qué se ajusta: "avería", "sobrante de conteo"…' },
          },
          required: ['producto', 'bodega', 'cantidad', 'signo', 'motivo'],
        },
      });
    }

    if (puede(P.cartera)) {
      defs.push(
        {
          name: 'buscar_cliente',
          description: 'Datos de un cliente por nombre o documento, con su saldo de cartera y días de mora.',
          input_schema: {
            type: 'object',
            properties: { texto: { type: 'string', description: 'Nombre o número de documento/NIT.' } },
            required: ['texto'],
          },
        },
        {
          name: 'cartera_pendiente',
          description:
            'Clientes con saldo pendiente por cobrar, de mayor a menor. Para "¿quién me debe?" o cobranza.',
          input_schema: {
            type: 'object',
            properties: { limite: { type: 'number', description: 'Cuántos devolver (por defecto 10).' } },
          },
        },
      );
    }

    return defs;
  }

  /**
   * El motor entrega el texto tal cual al modelo. Se devuelve JSON compacto y ya
   * formateado en pesos: el modelo redacta mucho mejor a partir de "$ 45.000" que
   * de un Decimal de Prisma, y así no inventa cifras al convertir.
   */
  async execute(name: string, input: Record<string, any>, ctx: ToolContext): Promise<string> {
    // Se registra CADA llamada: es la única forma de saber, viendo el log, si el
    // modelo consultó de verdad o improvisó, y con qué argumentos.
    this.logger.log(
      `herramienta ${name}(${JSON.stringify(input).slice(0, 180)})` +
        `${ctx.committing ? ' · CONFIRMADA' : ''} · usuario ${ctx.user.name}`,
    );

    // Segundo control: aunque la definición no se le ofreciera, el modelo podría
    // nombrar la herramienta. El permiso se comprueba al EJECUTAR, siempre.
    const exige = this.permisoDe(name);
    if (exige && !ctx.can(exige)) {
      this.logger.warn(`${name} denegada: ${ctx.user.name} no tiene ${exige}.`);
      return PERMISSION_DENIED;
    }

    switch (name) {
      case 'buscar_producto':
        return this.json(await this.buscarProducto(input.texto, ctx));
      case 'consultar_stock':
        return this.json(await this.consultarStock(input.texto, input.bodega, ctx));
      case 'consultar_precio':
        return this.json(await this.consultarPrecio(input.texto, ctx));
      case 'productos_bajo_minimo':
        return this.json(await this.bajoMinimo(input.limite));
      case 'listar_bodegas':
        return this.json(await this.listarBodegas());
      case 'ventas_del_dia':
        return this.json(await this.ventasDelDia(input.fecha));
      case 'buscar_cliente':
        return this.json(await this.buscarCliente(input.texto));
      case 'cartera_pendiente':
        return this.json(await this.carteraPendiente(input.limite));
      case 'ajustar_stock':
        return this.ajustarStock(input, ctx);
      case 'cotizar':
        return this.cotizar(input, ctx);
      default:
        return `Herramienta desconocida: ${name}`;
    }
  }

  private permisoDe(name: string): string | null {
    if (name === 'ajustar_stock') return P.inventarioEscribir;
    if (name === 'cotizar') return P.cotizaciones;
    if (['ventas_del_dia'].includes(name)) return P.reportes;
    if (['buscar_cliente', 'cartera_pendiente'].includes(name)) return P.cartera;
    return P.inventario;
  }

  /**
   * Cotización por chat, en las mismas dos fases que `ajustar_stock`: primero se
   * resuelve todo contra el catálogo y se pide confirmación, y solo con el "sí"
   * se escribe y se manda el PDF.
   *
   * Se apoya en `CotizacionesService`, el mismo que usa el POS: los precios, el
   * IVA de referencia, la numeración y la vigencia salen de un solo sitio. Una
   * cotización calculada aparte terminaría discrepando de la del mostrador.
   */
  private async cotizar(input: Record<string, any>, ctx: ToolContext): Promise<string> {
    if (ctx.committing) {
      try {
        const lineas = (input.lineas ?? []) as Array<{
          productoId: string;
          udmId: string;
          cantidad: number;
          nombre: string;
        }>;
        const cot = await this.cotizaciones.crear({
          terceroId: (input.terceroId as string) || undefined,
          lineas: lineas.map((l) => ({ productoId: l.productoId, udmId: l.udmId, cantidad: l.cantidad })),
        });

        const { archivo, nombre } = await this.cotizaciones.pdf(cot.id);
        const enviado = await ctx.sendDocument({
          data: archivo,
          fileName: nombre,
          mimetype: 'application/pdf',
          caption: `Cotización ${cot.numero} · ${pesos(cot.total)}`,
        });

        await ctx.audit({
          userId: ctx.user.id,
          action: 'cotizacion.crear',
          summary: `Cotización ${cot.numero} por WhatsApp · ${lineas.length} línea(s) · ${pesos(cot.total)}`,
          detail: { cotizacionId: cot.id, numero: cot.numero, pdfEnviado: enviado },
        });

        // Si el PDF no salió, la cotización EXISTE igual: se dice, en vez de
        // dejar a la persona esperando un archivo que no va a llegar.
        return enviado
          ? `Cotización ${cot.numero} creada por ${pesos(cot.total)} y enviada en PDF. Vigente hasta el ${cot.validaHasta.toLocaleDateString('es-CO')}.`
          : `Cotización ${cot.numero} creada por ${pesos(cot.total)}, pero el PDF no se pudo enviar. Queda guardada y se puede descargar desde el ERP.`;
      } catch (e) {
        return `No se pudo crear la cotización: ${(e as Error).message}`;
      }
    }

    // ── 1ª fase: resolver contra el catálogo ──────────────────────────────
    const items = Array.isArray(input.items) ? input.items : [];
    if (!items.length) return 'Para cotizar necesito al menos un producto con su cantidad.';
    if (items.length > MAX_LINEAS_COTIZACION) {
      return `Son demasiados productos para una cotización por chat (máximo ${MAX_LINEAS_COTIZACION}). Conviene que lo vea alguien del equipo.`;
    }

    const resueltas: Array<{ productoId: string; udmId: string; cantidad: number; nombre: string; precio: number }> = [];
    for (const item of items) {
      const cantidad = Number(item?.cantidad);
      const texto = String(item?.producto ?? '').trim();
      if (!texto) return 'Uno de los productos vino sin nombre. ¿Cuál es?';
      if (!Number.isFinite(cantidad) || cantidad <= 0) {
        return `¿Qué cantidad de "${texto}" necesita?`;
      }

      const candidatos = await this.productosQueCoinciden(texto, 3);
      if (!candidatos.length) return `No encontré ningún producto que coincida con "${texto}".`;
      if (candidatos.length > 1) {
        return `Para "${texto}" hay varias opciones: ${candidatos
          .map((p) => `${p.nombre} (${p.sku})`)
          .join(', ')}. ¿Cuál cotizo?`;
      }
      const producto = candidatos[0]!;

      const udmBase = await this.prisma.productoUdm.findFirst({
        where: { productoId: producto.id, esBase: true },
      });
      if (!udmBase) return `El producto "${producto.nombre}" no tiene unidad base configurada; no lo puedo cotizar.`;

      resueltas.push({
        productoId: producto.id,
        udmId: udmBase.udmId,
        cantidad,
        nombre: producto.nombre,
        precio: num(producto.precioVenta),
      });
    }

    // El cliente solo se resuelve para quien ya puede ver el maestro. Si no,
    // dejar buscar por nombre convertiría la cotización en un buscador de
    // clientes para cualquiera que escriba al número.
    let terceroId: string | undefined;
    let nombreCliente = 'Consumidor final';
    const pedido = String(input.cliente ?? '').trim();
    if (pedido && ctx.can(P.cartera)) {
      const tercero = await this.prisma.tercero.findFirst({
        where: {
          OR: [
            { nombre: { contains: pedido, mode: 'insensitive' } },
            { documento: { contains: pedido, mode: 'insensitive' } },
          ],
        },
        select: { id: true, nombre: true },
      });
      if (tercero) {
        terceroId = tercero.id;
        nombreCliente = tercero.nombre;
      }
    }

    // El total del resumen es SIN IVA a propósito: es el precio que devuelven
    // las herramientas y el que el prompt obliga a advertir. El definitivo, con
    // IVA, lo calcula el servicio y sale en el PDF.
    const subtotal = resueltas.reduce((s, l) => s + l.precio * l.cantidad, 0);
    const detalle = resueltas.map((l) => `${l.cantidad} × ${l.nombre}`).join(', ');

    return ctx.preparePending({
      // Redactado como lo diría alguien, no como un formulario: este texto se le
      // enseña TAL CUAL al cliente (`confirmPrompt` no lo pasa por el modelo, a
      // propósito), así que es la única parte de la conversación donde el tono
      // no lo pone el prompt sino este archivo.
      summary:
        `Le cotizo a ${nombreCliente}: ${detalle}. ` +
        `Va en ${pesos(subtotal)} sin IVA. Apenas confirme le llega el PDF por aquí.`,
      permission: P.cotizaciones,
      commitInput: {
        lineas: resueltas.map((l) => ({
          productoId: l.productoId,
          udmId: l.udmId,
          cantidad: l.cantidad,
          nombre: l.nombre,
        })),
        ...(terceroId ? { terceroId } : {}),
      },
    });
  }

  /**
   * ÚNICA escritura del bot, y en dos fases.
   *
   * 1ª llamada: resuelve nombres a ids, valida y devuelve `preparePending`. NO
   *    toca la base. El motor le muestra el resumen al usuario y espera un sí.
   * 2ª llamada (`ctx.committing`): llega con el `commitInput` guardado y el
   *    permiso RE-VALIDADO por el motor, y ahí sí se ejecuta.
   *
   * El ajuste se delega en `InventarioService.ajustar`, que genera el movimiento
   * de kardex. Escribir el saldo a mano desde aquí dejaría el kardex mintiendo,
   * que es exactamente lo que ese servicio existe para impedir.
   */
  private async ajustarStock(input: Record<string, any>, ctx: ToolContext): Promise<string> {
    if (ctx.committing) {
      try {
        const mov = await this.inventario.ajustar(
          {
            productoId: String(input.productoId),
            bodegaId: String(input.bodegaId),
            udmId: String(input.udmId),
            cantidad: Number(input.cantidad),
            signo: input.signo as 'POSITIVO' | 'NEGATIVO',
            motivo: String(input.motivo),
          },
          // Un invitado no tiene usuario real: el movimiento queda sin autor en
          // vez de atribuirse a alguien que no lo hizo.
          ctx.user.id.startsWith('invitado:') ? undefined : ctx.user.id,
        );
        await ctx.audit({
          userId: ctx.user.id,
          action: 'inventario.ajuste',
          summary: `Ajuste ${input.signo} de ${input.cantidad} · ${input.nombreProducto} en ${input.nombreBodega} (${input.motivo})`,
          detail: { movimientoId: (mov as { id?: string })?.id },
        });
        return `Listo. Ajuste ${input.signo === 'POSITIVO' ? '+' : '−'}${input.cantidad} aplicado a ${input.nombreProducto} en ${input.nombreBodega}.`;
      } catch (e) {
        return `No se pudo aplicar el ajuste: ${(e as Error).message}`;
      }
    }

    // ── 1ª fase: resolver y preparar ──────────────────────────────────────
    const cantidad = Number(input.cantidad);
    if (!Number.isFinite(cantidad) || cantidad <= 0) return 'La cantidad debe ser un número mayor que cero.';

    const productos = await this.productosQueCoinciden(String(input.producto ?? ''), 3);
    if (!productos.length) return `No encontré ningún producto que coincida con "${input.producto}".`;
    if (productos.length > 1) {
      // Ambiguo: se pregunta en vez de elegir. Un ajuste sobre el producto
      // equivocado es una corrección de inventario y una discusión con el jefe.
      return `Hay varios productos que coinciden: ${productos
        .map((p) => `${p.nombre} (${p.sku})`)
        .join(', ')}. ¿Cuál es?`;
    }
    const producto = productos[0]!;
    if (producto.esServicio) return `"${producto.nombre}" es un servicio: no maneja existencias.`;

    const bodegas = await this.prisma.bodega.findMany({
      where: {
        activa: true,
        OR: [
          { nombre: { contains: String(input.bodega ?? ''), mode: 'insensitive' } },
          { codigo: { contains: String(input.bodega ?? ''), mode: 'insensitive' } },
        ],
      },
      take: 3,
    });
    if (!bodegas.length) return `No encontré la bodega "${input.bodega}".`;
    if (bodegas.length > 1) {
      return `Hay varias bodegas que coinciden: ${bodegas.map((b) => b.nombre).join(', ')}. ¿Cuál es?`;
    }
    const bodega = bodegas[0]!;

    // La UDM base del producto: el ajuste se expresa en la unidad en la que se
    // lleva el kardex, no en la que se le ocurra al modelo.
    const udmBase = await this.prisma.productoUdm.findFirst({
      where: { productoId: producto.id, esBase: true },
      include: { udm: { select: { nombre: true } } },
    });
    if (!udmBase) return `El producto "${producto.nombre}" no tiene unidad base configurada.`;

    const saldo = await this.prisma.saldoInventario.findUnique({
      where: { productoId_bodegaId: { productoId: producto.id, bodegaId: bodega.id } },
    });
    const actual = num(saldo?.cantidad);
    const resultante = input.signo === 'NEGATIVO' ? actual - cantidad : actual + cantidad;
    if (resultante < 0) {
      return `No alcanza: en ${bodega.nombre} hay ${actual} de ${producto.nombre} y quiere descontar ${cantidad}.`;
    }

    return ctx.preparePending({
      summary:
        `Le ${input.signo === 'POSITIVO' ? 'sumo' : 'descuento'} ${cantidad} ${udmBase.udm.nombre} de ` +
        `${producto.nombre} (${producto.sku}) en ${bodega.nombre}, por ${input.motivo}. ` +
        `Quedaría en ${resultante}.`,
      permission: P.inventarioEscribir,
      commitInput: {
        productoId: producto.id,
        bodegaId: bodega.id,
        udmId: udmBase.udmId,
        cantidad,
        signo: input.signo,
        motivo: String(input.motivo),
        nombreProducto: producto.nombre,
        nombreBodega: bodega.nombre,
      },
    });
  }

  private json(valor: unknown): string {
    // Se recorta por si una consulta devuelve más de lo previsto: un resultado
    // gigante desplaza el resto del contexto y encarece cada turno.
    return JSON.stringify(valor).slice(0, 6000);
  }

  // ------------------------------------------------------------- productos

  /**
   * La última consulta de catálogo de cada conversación que SÍ nombraba algo.
   *
   * «El de 1/2» es una RESPUESTA, no una búsqueda: la persona está contestando
   * a lo que el agente le acaba de ofrecer. Sin esto la herramienta busca «1/2»
   * y devuelve el tubo, el codo, la unión, el registro y la manguera revueltos.
   *
   * Vive en memoria del proceso a propósito: es contexto de una conversación de
   * mostrador, no un hecho del negocio. Si el API se reinicia se pierde y la
   * persona repite el nombre, que es exactamente lo que pasaba antes.
   */
  private readonly ultimaConsulta = new Map<string, { texto: string; ts: number }>();

  /**
   * Pasadas seis horas, el hilo ya no es hilo: aunque la conversación de
   * WhatsApp sea la misma, quien escribe en la tarde no está contestando a lo
   * que se habló en la mañana.
   */
  private static readonly HILO_VIGENTE_MS = 6 * 60 * 60 * 1000;

  /** Árbol de categorías cacheado; cambia con el catálogo, no con cada mensaje. */
  private categoriasCache: {
    ts: number;
    filas: Array<{ id: string; nombre: string; padreId: string | null }>;
  } | null = null;

  /**
   * Traduce las familias que sugiere la consulta a categorías REALES de la base.
   *
   * En Aló Móvil la tabla de sinónimos apunta a un código de categoría (`CEL`,
   * `COM`); aquí las categorías solo tienen nombre, así que se resuelven contra
   * los nombres normalizados —sin tildes ni mayúsculas— y se comparan por
   * contenido en ambos sentidos: «fontaneria» encuentra igual a «Fontanería» que
   * a «Fontanería y baños» si mañana la renombran.
   *
   * Se incluyen las subcategorías: quien pregunta por pinturas quiere lo que
   * cuelgue de Pinturas, no solo lo que esté colgado exactamente ahí.
   */
  private async categoriasDeFamilias(familias: string[]): Promise<string[]> {
    if (!familias.length) return [];

    if (!this.categoriasCache || Date.now() - this.categoriasCache.ts > 5 * 60 * 1000) {
      this.categoriasCache = {
        ts: Date.now(),
        filas: await this.prisma.categoria.findMany({ select: { id: true, nombre: true, padreId: true } }),
      };
    }
    const filas = this.categoriasCache.filas;
    const alias = familias.flatMap((f) => nombresDeFamilia(f));

    const raices = filas.filter((c) => {
      const nombre = normalizar(c.nombre);
      return alias.some((a) => nombre.includes(a) || a.includes(nombre));
    });

    // Descendientes, por si el negocio cuelga subcategorías de una familia.
    const ids = new Set(raices.map((c) => c.id));
    let crecio = true;
    while (crecio) {
      crecio = false;
      for (const c of filas) {
        if (!ids.has(c.id) && c.padreId && ids.has(c.padreId)) {
          ids.add(c.id);
          crecio = true;
        }
      }
    }
    return [...ids];
  }

  /**
   * Completa una consulta que no se sostiene sola con la anterior del hilo.
   *
   * Se hereda la CONSULTA en crudo, no sus términos ya procesados: quien la
   * reciba la vuelve a resolver entera —familia incluida—, y así «plomería»
   * sigue traduciéndose a su categoría en vez de exigirse como texto que no
   * existe en ningún nombre del catálogo.
   */
  private resolverConsulta(texto: string, ctx?: ToolContext): { consulta: string; heredadoDe: string } {
    const consulta = String(texto ?? '');
    if (!ctx?.convKey) return { consulta, heredadoDe: '' };

    // Si la consulta ya nombra algo, manda ella: quien pregunta por cemento tras
    // hablar de tubos cambió de tema, y arrastrar el tubo sería no escucharlo.
    const nombraAlgo = terminosDiscriminantes(consulta).length > 0 || familiasSugeridas(consulta).length > 0;
    if (nombraAlgo) {
      this.ultimaConsulta.set(ctx.convKey, { texto: consulta, ts: Date.now() });
      return { consulta, heredadoDe: '' };
    }

    const previa = this.ultimaConsulta.get(ctx.convKey);
    if (!previa || Date.now() - previa.ts > ConsultasToolset.HILO_VIGENTE_MS) {
      return { consulta, heredadoDe: '' };
    }
    return { consulta: `${previa.texto} ${consulta}`.trim(), heredadoDe: previa.texto };
  }

  /**
   * LA CONSULTA SE RESUELVE EN DOS PLANOS, Y LOS DOS FILTRAN.
   *
   * · La FAMILIA, para las palabras que nombran un oficio entero («plomería»,
   *   «eléctricos»). No están escritas en ningún producto: se traducen a
   *   categorías.
   * · El TEXTO, término a término, para lo que sí distingue una referencia
   *   («tubo», «pvc», «1/2»).
   *
   * Combinarlos es lo que hace que «tubería de 1/2» devuelva los de media
   * pulgada y no toda la fontanería. Los sinónimos se quitan de los términos
   * textuales: exigir «plomeria» como texto no encuentra nada.
   *
   * Después se AFLOJA POR ETAPAS antes de decir que no hay. Decir «no
   * manejamos eso» teniendo el producto es el peor error posible —no es que
   * responda mal, es que despide al cliente—, así que cada escalón renuncia a
   * una restricción de la CONSULTA, nunca a la verdad sobre el inventario.
   */
  private async buscarEnCatalogo(texto: string, limite: number, ctx?: ToolContext) {
    const { consulta: dicha, heredadoDe } = this.resolverConsulta(texto, ctx);

    // PRIMERO se traduce la jerga y después se trocea. Al revés no funciona: el
    // troceo parte «pegar tubo de pvc» en tres términos obligatorios y ya no hay
    // frase que reconocer. Ver `traducirJerga`.
    const { consulta, comoCatalogo } = traducirJerga(dicha);

    const familias = familiasSugeridas(consulta);
    const categoriaIds = await this.categoriasDeFamilias(familias);
    const terminos = terminosDeBusqueda(consulta).filter((t) => !esSinonimoDeFamilia(t));

    const porTermino = (termino: string) => ({
      OR: [
        // El texto se compara con los patrones tolerantes a la tilde: el cliente
        // escribe «instalacion» y el catálogo dice «instalación».
        ...patronesDeTermino(termino).flatMap((patron) => [
          { nombre: { contains: patron, mode: 'insensitive' as const } },
          // Por el nombre de la categoría también: cubre las que cree el negocio
          // después sin tocar la tabla de sinónimos.
          { categoria: { nombre: { contains: patron, mode: 'insensitive' as const } } },
        ]),
        // Los códigos van literales: no llevan tilde y abrirlos a comodines solo
        // traería ruido.
        { sku: { contains: termino, mode: 'insensitive' as const } },
        { codigoBarras: { contains: termino, mode: 'insensitive' as const } },
      ],
    });

    const buscar = (usarTerminos: string[], usarCategorias: string[]) =>
      this.prisma.producto.findMany({
        where: {
          activo: true,
          ...(usarCategorias.length ? { categoriaId: { in: usarCategorias } } : {}),
          ...(usarTerminos.length ? { AND: usarTerminos.map(porTermino) } : {}),
          // Sin nada con qué filtrar queda la frase cruda: mejor eso que todo.
          ...(usarTerminos.length || usarCategorias.length ? {} : porTermino(consulta)),
        },
        include: { categoria: { select: { nombre: true } } },
        // Se trae más de lo que se devuelve para poder ORDENAR por existencia
        // antes de recortar: con `take: 5` a secas, «tornillos» podía devolver
        // cinco agotados de siete y el agente terminaba diciendo que no hay.
        take: 60,
      });

    let productos = await buscar(terminos, categoriaIds);

    if (!productos.length && terminos.length > 2) {
      // «Tubo PVC sanitario de 4 pulgadas reforzado»: basta que un término no
      // esté escrito en el catálogo para no devolver nada. Los dos primeros
      // llevan el producto.
      productos = await buscar(terminos.slice(0, 2), categoriaIds);
    }
    if (!productos.length && terminos.length && categoriaIds.length) {
      // La familia pudo equivocarse (algo de «eléctricos» que el catálogo tiene
      // en otra categoría). El texto manda sobre la traducción.
      productos = await buscar(terminos, []);
    }
    if (!productos.length && comoCatalogo.length) {
      // Lo traducido es lo ÚNICO firme de la frase: «tarugos para colgar un
      // cuadro» se resolvió a chazo, y ni «colgar» ni «cuadro» están escritos en
      // ningún nombre del catálogo. Antes de rendirse se prueba con el nombre
      // bueno a secas, que es lo que el vendedor habría ido a buscar al estante.
      productos = await buscar(terminosDeBusqueda(comoCatalogo.join(' ')), []);
    }
    if (!productos.length && categoriaIds.length) {
      // Última red: la familia entera. Mejor ofrecer de más que despedir.
      productos = await buscar([], categoriaIds);
    }

    // La existencia sale del saldo por bodega, no del producto: es lo único que
    // decide si algo se puede ofrecer o no.
    const saldos = productos.length
      ? await this.prisma.saldoInventario.groupBy({
          by: ['productoId'],
          where: { productoId: { in: productos.map((p) => p.id) } },
          _sum: { cantidad: true },
        })
      : [];
    const existencias = new Map(saldos.map((s) => [s.productoId, num(s._sum.cantidad)]));
    const disponible = (p: (typeof productos)[number]) =>
      p.esServicio ? Number.POSITIVE_INFINITY : existencias.get(p.id) ?? 0;

    // Lo que hay primero. `sort` es estable, así que dentro de cada grupo se
    // conserva el orden que trajo la consulta.
    const ordenados = [...productos].sort((a, b) => Number(disponible(b) > 0) - Number(disponible(a) > 0));

    return {
      productos: ordenados.slice(0, limite),
      encontrados: productos.length,
      existencias,
      interpretadoComo: heredadoDe ? consulta : undefined,
      entendidoComo: comoCatalogo.length ? comoCatalogo.join(', ') : undefined,
    };
  }

  /**
   * Compatibilidad para quien solo necesita las filas (ajuste de inventario).
   * No hereda el hilo a propósito: preparar un ajuste sobre el producto que la
   * persona no nombró es una corrección de inventario y una discusión con el
   * jefe.
   */
  private async productosQueCoinciden(texto: string, limite = 5) {
    const { productos } = await this.buscarEnCatalogo(texto, limite);
    return productos;
  }

  /**
   * DOS LISTAS, NO UNA CON UN NÚMERO QUE HAY QUE MIRAR.
   *
   * Antes salía una sola lista con un campo `existencias`, y había que confiar
   * en que el modelo comparara ese número contra cero antes de ofrecer nada. No
   * es fiable, y el error es el peor de todos: ofrecer algo agotado y tener que
   * desdecirse dos mensajes después.
   *
   * Con la existencia en la ESTRUCTURA —lo que hay en un sitio, lo agotado en
   * otro— ofrecer lo que no hay deja de ser un descuido de lectura. Lo agotado
   * se manda igual, pero pelado: sirve para decir «ese está agotado, ¿le sirve
   * este otro?», que es una conversación que sigue, no una que se cierra.
   */
  private async buscarProducto(texto: string, ctx?: ToolContext) {
    const { productos, encontrados, existencias, interpretadoComo, entendidoComo } =
      await this.buscarEnCatalogo(texto, 24, ctx);
    if (!productos.length) {
      return {
        encontrados: 0,
        nota:
          `No APARECE nada parecido a "${texto}" en el catálogo. Dilo así —que no aparece ` +
          'registrado, no que no exista— y ofrece confirmarlo con alguien del equipo o ' +
          'buscar algo equivalente. No inventes productos ni precios.',
      };
    }

    const filas = productos.map((p) => ({
      sku: p.sku,
      nombre: p.nombre,
      categoria: p.categoria?.nombre ?? null,
      precio: pesos(p.precioVenta),
      existencias: p.esServicio ? 'servicio (no maneja existencias)' : existencias.get(p.id) ?? 0,
      stockMinimo: num(p.stockMinimo),
      hay: p.esServicio || (existencias.get(p.id) ?? 0) > 0,
    }));

    const disponibles = filas.filter((f) => f.hay).slice(0, 8).map(({ hay: _hay, ...resto }) => resto);
    const agotados = filas
      .filter((f) => !f.hay)
      .slice(0, 4)
      .map((f) => ({ sku: f.sku, nombre: f.nombre }));

    return {
      encontrados,
      nota: !disponibles.length
        ? 'Existe en el catálogo pero NO hay existencia de ninguno. No lo ofrezcas como ' +
          'disponible: dilo y ofrece avisarle cuando llegue o buscar algo parecido.'
        : 'Ofrece SOLO lo de `disponibles`. Lo de `agotados` existe pero no hay: ' +
          'menciónalo únicamente para proponer una alternativa.',
      // Que el modelo SEPA que se completó con lo anterior de la conversación:
      // si la persona en realidad cambió de tema, tiene que poder darse cuenta y
      // volver a buscar en vez de seguir mostrando lo mismo.
      interpretado_como: interpretadoComo,
      // Lo que se pidió con palabras del oficio, ya en las del catálogo. Sirve
      // para devolvérselo a la persona con el nombre bueno.
      entendido_como: entendidoComo,
      hay_mas: encontrados > disponibles.length + agotados.length ? encontrados : undefined,
      disponibles,
      agotados: agotados.length ? agotados : undefined,
    };
  }

  private async consultarStock(texto: string, bodega?: string, ctx?: ToolContext) {
    const { productos, interpretadoComo, entendidoComo } = await this.buscarEnCatalogo(texto, 3, ctx);
    if (!productos.length) return { mensaje: `Ningún producto coincide con "${texto}".` };

    const resultado: Array<Record<string, unknown>> = [];
    for (const p of productos) {
      const saldos = await this.prisma.saldoInventario.findMany({
        where: {
          productoId: p.id,
          ...(bodega
            ? {
                bodega: {
                  OR: [
                    { nombre: { contains: bodega, mode: 'insensitive' } },
                    { codigo: { contains: bodega, mode: 'insensitive' } },
                  ],
                },
              }
            : {}),
        },
        include: { bodega: { select: { nombre: true, ciudad: true } } },
      });
      resultado.push({
        sku: p.sku,
        nombre: p.nombre,
        total: p.esServicio ? 'servicio (no maneja existencias)' : saldos.reduce((a, s) => a + num(s.cantidad), 0),
        stockMinimo: num(p.stockMinimo),
        porBodega: saldos
          .filter((s) => num(s.cantidad) !== 0)
          .map((s) => ({
            bodega: s.bodega.nombre,
            ciudad: s.bodega.ciudad,
            cantidad: num(s.cantidad),
          })),
      });
    }
    return { interpretado_como: interpretadoComo, entendido_como: entendidoComo, productos: resultado };
  }

  private async consultarPrecio(texto: string, ctx?: ToolContext) {
    const { productos, existencias, interpretadoComo, entendidoComo } = await this.buscarEnCatalogo(texto, 3, ctx);
    if (!productos.length) return { mensaje: `Ningún producto coincide con "${texto}".` };

    const precios = await this.prisma.precioProducto.findMany({
      where: { productoId: { in: productos.map((p) => p.id) } },
      include: { lista: { select: { nombre: true } }, udm: { select: { nombre: true } } },
    });

    return {
      interpretado_como: interpretadoComo,
      entendido_como: entendidoComo,
      productos: productos.map((p) => ({
        sku: p.sku,
        nombre: p.nombre,
        precioMostrador: pesos(p.precioVenta),
        // El precio sin la existencia hace prometer lo que no hay: quien
        // pregunta cuánto vale casi siempre pregunta para venir por él.
        existencias: p.esServicio ? 'servicio (no maneja existencias)' : existencias.get(p.id) ?? 0,
        nota: 'Los precios son SIN IVA; el IVA se liquida al facturar.',
        listas: precios
          .filter((pr) => pr.productoId === p.id)
          .map((pr) => ({ lista: pr.lista.nombre, udm: pr.udm.nombre, precio: pesos(pr.precio) })),
      })),
    };
  }

  /**
   * El mínimo vive en el producto y la existencia en el saldo por bodega, así que
   * la comparación se hace en memoria tras agrupar. Con un catálogo de ferretería
   * (miles de referencias, no millones) es de sobra.
   */
  private async bajoMinimo(limite = 15) {
    const productos = await this.prisma.producto.findMany({
      where: { activo: true, esServicio: false, stockMinimo: { gt: 0 } },
      select: { id: true, sku: true, nombre: true, stockMinimo: true },
    });
    if (!productos.length) return { productos: [], mensaje: 'Ningún producto tiene stock mínimo definido.' };

    const saldos = await this.prisma.saldoInventario.groupBy({
      by: ['productoId'],
      where: { productoId: { in: productos.map((p) => p.id) } },
      _sum: { cantidad: true },
    });
    const total = new Map(saldos.map((s) => [s.productoId, num(s._sum.cantidad)]));

    const faltantes = productos
      .map((p) => ({
        sku: p.sku,
        nombre: p.nombre,
        existencias: total.get(p.id) ?? 0,
        minimo: num(p.stockMinimo),
      }))
      .filter((p) => p.existencias < p.minimo)
      .sort((a, b) => a.existencias - a.minimo - (b.existencias - b.minimo))
      .slice(0, Math.min(Number(limite) || 15, 30));

    return { cuantos: faltantes.length, productos: faltantes };
  }

  private async listarBodegas() {
    return {
      bodegas: await this.prisma.bodega.findMany({
        where: { activa: true },
        select: { codigo: true, nombre: true, ciudad: true, direccion: true, esPrincipal: true },
        orderBy: { nombre: 'asc' },
      }),
    };
  }

  // --------------------------------------------------------------- ventas
  private async ventasDelDia(fecha?: string) {
    // La fecha se interpreta en la zona del negocio: preguntar por "hoy" a las 7
    // de la mañana en Colombia no puede devolver las ventas de ayer por UTC.
    const base = fecha ? new Date(`${fecha}T00:00:00-05:00`) : new Date();
    if (Number.isNaN(base.getTime())) return { error: `Fecha inválida: "${fecha}". Usa AAAA-MM-DD.` };

    // La ventana se arma con el desplazamiento de Colombia (-05:00), NO con
    // `new Date(año, mes, día)`: ese constructor usa la zona del SERVIDOR.
    //
    // Es lo que pasaba hasta el 2026-09-06: en un servidor en Europa (UTC+2) el
    // día iba de las 17:00 del día anterior a las 17:00 de Bogotá, así que las
    // ventas de la tarde caían fuera y el bot contestaba "ayer no se vendió
    // nada" un día con 4 facturas. No fallaba, MENTÍA — y solo en el servidor de
    // demos, porque en uno en Bogotá las dos cuentas dan lo mismo.
    // Colombia no tiene horario de verano, así que el -05:00 fijo es correcto.
    const ymd = base.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
    const desde = new Date(`${ymd}T00:00:00-05:00`);
    const hasta = new Date(desde.getTime() + 86_400_000);

    const facturas = await this.prisma.factura.findMany({
      where: { creadoEn: { gte: desde, lt: hasta }, estado: { not: 'ANULADA' } },
      include: { bodega: { select: { nombre: true } } },
    });

    const porSede = new Map<string, { facturas: number; total: number }>();
    for (const f of facturas) {
      const k = f.bodega.nombre;
      const acc = porSede.get(k) ?? { facturas: 0, total: 0 };
      acc.facturas += 1;
      acc.total += num(f.total);
      porSede.set(k, acc);
    }
    const total = facturas.reduce((a, f) => a + num(f.total), 0);

    return {
      fecha: desde.toLocaleDateString('es-CO', { timeZone: 'America/Bogota' }),
      facturas: facturas.length,
      total: pesos(total),
      ticketPromedio: facturas.length ? pesos(total / facturas.length) : pesos(0),
      porSede: [...porSede.entries()].map(([bodega, v]) => ({
        bodega,
        facturas: v.facturas,
        total: pesos(v.total),
      })),
    };
  }

  // -------------------------------------------------------------- clientes
  private async buscarCliente(texto: string) {
    const clientes = await this.prisma.tercero.findMany({
      where: {
        esCliente: true,
        OR: [{ nombre: { contains: texto, mode: 'insensitive' } }, { documento: { contains: texto } }],
      },
      include: { listaPrecio: { select: { nombre: true } } },
      take: 5,
    });
    if (!clientes.length) return { mensaje: `Ningún cliente coincide con "${texto}".` };

    return {
      clientes: clientes.map((c) => ({
        nombre: c.nombre,
        documento: `${c.tipoDocumento} ${c.documento}`,
        telefono: c.telefono,
        ciudad: c.ciudad,
        listaPrecio: c.listaPrecio?.nombre ?? 'General',
        saldoCartera: pesos(c.saldoCartera),
        diasMora: c.diasMora,
        limiteCredito: pesos(c.limiteCredito),
        bloqueado: c.bloqueado,
      })),
    };
  }

  private async carteraPendiente(limite = 10) {
    const donde = { esCliente: true, saldoCartera: { gt: 0 } };

    /*
     * El total se agrega sobre TODA la cartera, no sobre los que caben en la
     * respuesta.
     *
     * Antes se sumaban las filas devueltas y el campo se llamaba igual, así que
     * pedir "los cinco más grandes" hacía que el agente contestara «el total por
     * cobrar es de $ 9.876.203» cuando eran $ 17 millones. Al dueño le llegaba un
     * número redondo, creíble y falso — el peor de los tres.
     */
    const [clientes, agregado] = await Promise.all([
      this.prisma.tercero.findMany({
        where: donde,
        orderBy: { saldoCartera: 'desc' },
        take: Math.min(Number(limite) || 10, 25),
        select: { nombre: true, documento: true, saldoCartera: true, diasMora: true, bloqueado: true },
      }),
      this.prisma.tercero.aggregate({ where: donde, _sum: { saldoCartera: true }, _count: true }),
    ]);

    return {
      cuantos: clientes.length,
      clientesConSaldo: agregado._count,
      totalPorCobrar: pesos(num(agregado._sum.saldoCartera)),
      sumaDeLosListados: pesos(clientes.reduce((a, c) => a + num(c.saldoCartera), 0)),
      clientes: clientes.map((c) => ({
        nombre: c.nombre,
        documento: c.documento,
        saldo: pesos(c.saldoCartera),
        diasMora: c.diasMora,
        bloqueado: c.bloqueado,
      })),
    };
  }
}
