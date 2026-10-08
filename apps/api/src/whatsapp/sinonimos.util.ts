/**
 * Traduce cómo habla un cliente de ferretería a lo que está escrito en el
 * catálogo.
 *
 * ── Por qué existe ──────────────────────────────────────────────────────────
 * La búsqueda del agente comparaba la frase entera contra el nombre, el SKU y
 * el código de barras. Nada de eso contiene la palabra «plomería», así que
 * «necesito algo de plomería» devolvía cero con quince referencias de
 * fontanería en existencia, y el agente contestaba —correctamente, según lo que
 * le llegaba— que no manejamos eso. Quien no es del oficio pregunta por la
 * FAMILIA («eléctricos», «pinturas»), no por el nombre exacto de la referencia:
 * es justo el cliente al que más hay que entenderle.
 *
 * Portado de `agents/tools/catalog-synonyms.util.ts` del ERP de Aló Móvil, que
 * es donde se descubrió el problema en producción. Lo que cambia aquí es el
 * vocabulario —cemento y tubería en vez de celulares— y cómo se resuelve la
 * familia: allá las categorías tienen código (`CEL`, `COM`) y aquí solo nombre,
 * así que esta tabla apunta a un nombre canónico y quien consulta lo resuelve
 * contra las categorías reales de la base (ver `ConsultasToolset`).
 *
 * ── Dos tablas, dos problemas distintos ─────────────────────────────────────
 * · `FAMILIAS` traduce el OFICIO a una categoría («plomería» → Fontanería).
 *   SOLO palabras genéricas de familia: nunca un producto concreto, porque
 *   «cemento» ya lo encuentra la búsqueda por nombre y meterlo aquí haría que
 *   pedir cemento arrastrara las treinta y una referencias de construcción. La
 *   regla es: si la palabra distingue UN producto, va por texto; si nombra una
 *   FAMILIA entera, va acá.
 * · `JERGA` traduce el TRABAJO o la palabra regional al nombre exacto de una
 *   referencia («algo para pegar tubo de PVC» → soldadura PVC, «clavos» →
 *   puntilla). Es lo contrario que la anterior: apunta a un producto, no a una
 *   categoría, y reescribe la consulta antes de trocearla.
 *
 * El nombre de la categoría se busca aparte, en el propio `OR` de la consulta,
 * para que una categoría que cree el negocio («Jardinería») funcione sin tocar
 * esta tabla. Esto cubre lo otro: lo que el cliente dice y NO coincide con el
 * nombre que le pusimos a la categoría.
 */

/** Términos del mostrador → nombre canónico de la familia en el catálogo. */
const FAMILIAS: Record<string, string[]> = {
  construccion: [
    'construccion',
    'material de construccion',
    'materiales de construccion',
    'obra negra',
    'obra gris',
    'obra blanca',
    'mamposteria',
  ],
  herramientas: [
    'herramienta',
    'herramientas',
    'herramienta electrica',
    'herramientas electricas',
    'herramienta manual',
    'herramientas manuales',
  ],
  fontaneria: [
    'fontaneria',
    'plomeria',
    'gasfiteria',
    'tuberia',
    'tuberias',
    'hidraulico',
    'hidraulicos',
  ],
  electricos: [
    'electrico',
    'electricos',
    'electricidad',
    'material electrico',
    'iluminacion',
    'luz',
    'luces',
  ],
  pinturas: ['pintura', 'pinturas', 'acabado', 'acabados', 'pintar'],
  tornilleria: [
    'tornillo',
    'tornillos',
    'tornilleria',
    'fijacion',
    'fijaciones',
    'anclaje',
    'anclajes',
  ],
  seguridad: [
    'seguridad',
    'seguridad industrial',
    'epp',
    'dotacion',
    'proteccion personal',
    'implementos de seguridad',
    'elementos de proteccion',
  ],
};

/**
 * Deja el texto comparable: minúsculas y sin tildes.
 *
 * Sin esto «fontanería» y «fontaneria» son dos palabras distintas, y el cliente
 * escribe la que le quede más cerca en el teclado del teléfono. Se exporta
 * porque quien resuelve la familia contra la base tiene que normalizar también
 * el nombre de la categoría («Eléctricos» → «electricos») o no pegan nunca.
 */
export function normalizar(texto: string): string {
  return String(texto ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * ── Jerga del mostrador: lo que se PIDE → lo que está ESCRITO ───────────────
 *
 * Nadie entra a una ferretería a pedir «Soldadura PVC 1/4 galón». Entra a pedir
 * «algo para pegar tubo». Un vendedor con años en el oficio traduce eso sin
 * pensarlo; la búsqueda, no: exigía «pegar» Y «tubo» Y «pvc» contra los nombres
 * del catálogo, ninguno de los cuales contiene la palabra «pegar», y devolvía
 * cero teniendo las dos referencias en existencia. El agente entonces contestaba
 * —de buena fe, según lo que le llegaba— que no aparece registrado, y perdía una
 * venta de algo que estaba en el estante. Ese es el caso que abrió esta tabla, y
 * es el más caro de todos los que puede cometer: no responde mal, despide.
 *
 * Tres clases de entrada, y ninguna más:
 *
 *   1. EL TRABAJO en vez del producto: «pegar tubo», «tapar goteras».
 *   2. LA PALABRA DE OTRA REGIÓN: aquí se dice puntilla, chazo y peinilla; quien
 *      llegó de otro lado dice clavo, tarugo y machete. Los dos compran igual.
 *   3. LA MARCA VUELTA NOMBRE COMÚN: colbón, eternit, varsol. Se traducen al
 *      genérico porque el catálogo no vende marcas, vende referencias.
 *
 * La sustitución REEMPLAZA el trozo que casó, no lo añade: si «pegar tubo de
 * pvc» dejara sus palabras en la consulta, «tubo» seguiría exigiéndose contra
 * «Soldadura PVC» y el resultado volvería a ser cero.
 *
 * Antes de agregar una entrada, comprobar que el destino EXISTE en el catálogo
 * (`eval/verificar-jerga.ts` lo comprueba con la base delante). Traducir
 * a un nombre que no está escrito en ninguna parte cambia un cero por otro cero
 * y encima esconde el motivo.
 */
const HUECO = String.raw`[a-z0-9/"' ]{0,24}`;

const JERGA: Array<[RegExp, string]> = [
  // ── Adhesivos y químicos ─────────────────────────────────────────────────
  // El caso fundacional. «Soldadura» es como se llama la pega del PVC en el
  // oficio, y es justo la palabra que el cliente NO usa.
  [new RegExp(String.raw`\b(pega|pegar|pegante|pegamento|cemento solvente)\b${HUECO}\bpvc\b`), 'soldadura pvc'],
  [new RegExp(String.raw`\b(pega|pegar|pegante|pegamento)\b${HUECO}\b(tubo|tubos|tuberia)\b`), 'soldadura pvc'],
  [new RegExp(String.raw`\b(pega|pegar|pegante|pegamento)\b${HUECO}\b(ceramica|baldosa|baldosin|enchape|tableta)\b`), 'pegante ceramico'],
  [new RegExp(String.raw`\b(pega|pegar|pegante|pegamento)\b${HUECO}\b(madera|mueble|muebles|formica)\b`), 'pegante madera'],
  [/\bcolbon\b/, 'pegante madera'],
  [/\b(super\s?bonder|pega\s?loca)\b/, 'pegante instantaneo'],
  // «Se me está metiendo el agua»: el producto se llama impermeabilizante y esa
  // palabra no la dice quien tiene el problema, la dice quien vende la solución.
  [/\b(gotera|goteras|filtracion|filtraciones|impermeabilizar)\b/, 'impermeabilizante'],
  [/\bsellante\b/, 'sellador'],
  [/\b(varsol|disolvente)\b/, 'thinner'],

  // ── Fijación ─────────────────────────────────────────────────────────────
  // En Colombia el catálogo dice puntilla y chazo; medio continente pide clavo,
  // tarugo o taquete. Es la misma bolsa.
  [/\bclavos?\b/, 'puntilla'],
  [/\b(tarugos?|ramplugs?|taquetes?)\b/, 'chazo'],
  [/\b(allen|bristol)\b/, 'hexagonal'],

  // ── Eléctricos ───────────────────────────────────────────────────────────
  [/\b(focos?|bombillas?|ampolletas?)\b/, 'bombillo'],
  [/\b(toma\s?corrientes?|tomacorrientes?|enchufes?)\b/, 'toma'],
  [/\b(apagador(es)?|suiches?|switch(es)?|suich)\b/, 'interruptor'],
  [/\b(multitomas?|regletas?)\b/, 'extension electrica'],
  [/\b(teipe|tape electrico)\b/, 'cinta aislante'],
  [/\btester\b/, 'multimetro'],

  // ── Herramientas ─────────────────────────────────────────────────────────
  [/\b(esmeril|amoladora|radial)\b/, 'pulidora'],
  [/\b(desarmador(es)?|atornillador(es)?)\b/, 'destornillador'],
  [/\b(llave inglesa|llave de tubo|perico)\b/, 'llave de expansion'],
  [/\b(arco de sierra|sierra para metal|sierra de metal)\b/, 'segueta'],
  [/\b(porra|almadana)\b/, 'mazo'],

  // ── Fontanería ───────────────────────────────────────────────────────────
  // El catálogo dice «Grifería»: ni «grifo» ni «canilla» están contenidos en esa
  // palabra, así que ninguna de las dos encontraba nada.
  [/\b(grifos?|canillas?|llave del agua|llave de agua)\b/, 'griferia'],
  [/\b(inodoros?|pocetas?|e[xs]cusados?|taza del bano)\b/, 'sanitario'],
  [/\b(motobombas?|bomba de agua)\b/, 'bomba'],

  // ── Construcción y pintura ───────────────────────────────────────────────
  // «Hierro de media» es varilla corrugada. Va DESPUÉS de la regla de pintura
  // para que «pintura para hierro» siga siendo esmalte y no varilla.
  [new RegExp(String.raw`\bpinturas?\b${HUECO}\b(metal|metalica|rejas?|hierro)\b`), 'esmalte'],
  [/\b(hierros?|fierros?)\b/, 'varilla'],
  [/\beternit\b/, 'teja fibrocemento'],

  // ── Cerrajería ───────────────────────────────────────────────────────────
  [/\bchapas?\b/, 'cerradura'],
  [/\bgoznes?\b/, 'bisagra'],
  [new RegExp(String.raw`\b(copia|duplicar|duplicado)\b${HUECO}\bllaves?\b`), 'duplicado de llave'],

  // ── Seguridad y jardinería ───────────────────────────────────────────────
  [/\b(cubrebocas|mascarillas?|barbijos?|nasobucos?)\b/, 'tapabocas'],
  [/\bpeinillas?\b/, 'machete'],
  [/\bfertilizantes?\b/, 'abono'],
  [/\b(bomba de fumigar|aspersora)\b/, 'fumigadora'],
  [/\b(podadoras?|tijeras? de jardin)\b/, 'tijera de podar'],
];

/**
 * Reescribe la consulta en las palabras del catálogo.
 *
 * Devuelve también QUÉ se tradujo, y eso no es para el log: viaja hasta el
 * agente para que pueda decirlo en voz alta —«¿la soldadura líquida para PVC?
 * sí señor»—. Un vendedor que entiende «algo para pegar tubo» lo confirma con
 * el nombre bueno; ese eco es justo lo que hace que del otro lado parezca que
 * hay alguien que sabe del oficio, y no un buscador con suerte.
 */
export function traducirJerga(consulta: string): { consulta: string; comoCatalogo: string[] } {
  let texto = normalizar(consulta);
  const comoCatalogo: string[] = [];
  for (const [dice, catalogo] of JERGA) {
    if (!dice.test(texto)) continue;
    // Global para que «clavos y tornillos» traduzca las dos apariciones; las
    // expresiones se declaran sin la bandera para poder usar `test` sin
    // arrastrar `lastIndex` entre llamadas.
    texto = texto.replace(new RegExp(dice.source, 'g'), catalogo);
    if (!comoCatalogo.includes(catalogo)) comoCatalogo.push(catalogo);
  }
  return { consulta: texto, comoCatalogo };
}

/**
 * Familias que sugiere la consulta, o lista vacía si ninguna.
 *
 * Busca por PALABRA COMPLETA, no por substring: «luz» no puede activarse dentro
 * de «lija», ni «obra» dentro de «sobra». Y mira la frase entera, así que
 * «necesito algo para la plomería del baño» resuelve igual que «plomería» —que
 * es como pregunta la gente, no con una palabra suelta.
 */
export function familiasSugeridas(consulta: string): string[] {
  const texto = normalizar(consulta);
  if (!texto) return [];

  const familias: string[] = [];
  for (const [familia, terminos] of Object.entries(FAMILIAS)) {
    const pega = terminos.some((termino) =>
      new RegExp(`(^|[^a-z0-9])${termino}([^a-z0-9]|$)`).test(texto),
    );
    if (pega) familias.push(familia);
  }
  return familias;
}

/**
 * Palabras que no distinguen nada y solo estorban al buscar.
 *
 * `bulto` está aquí por un caso real: el cliente preguntó por «el bulto de
 * cemento gris», la comparación literal exigió que el producto contuviera
 * «bulto» y `Cemento gris 50kg` —que es como está escrito— no lo contiene. El
 * agente le dijo que no había, con doscientos sesenta en existencia. La unidad
 * de venta la dice el mostrador; el catálogo escribe el peso.
 */
const RUIDO = new Set([
  // Artículos, preposiciones y conectores.
  'de', 'del', 'la', 'las', 'el', 'los', 'un', 'una', 'unos', 'unas',
  'para', 'con', 'sin', 'en', 'y', 'o', 'que', 'por', 'al', 'lo',
  'me', 'mi', 'te', 'se', 'su', 'sus', 'este', 'esta', 'ese', 'esa',
  // Cómo se pregunta en el mostrador.
  'tienen', 'tiene', 'tienes', 'hay', 'quiero', 'busco', 'necesito',
  'venden', 'vende', 'manejan', 'maneja', 'consigo', 'queda', 'quedan',
  'cuanto', 'cuantos', 'cuantas', 'cuesta', 'cuestan', 'vale', 'valen',
  'precio', 'precios', 'valor', 'disponible', 'disponibles',
  'disponibilidad', 'existencia', 'existencias', 'stock', 'inventario',
  'porfa', 'favor', 'hola', 'buenas', 'buenos', 'dias', 'tardes', 'noches',
  'gracias', 'ustedes', 'señor', 'senor', 'don', 'necesitaria', 'regaleme',
  // Rellenos con los que se abre una pregunta sin nombrar nada. «algo» era el
  // peor: en «algo para pegar tubo de PVC» entraba como término OBLIGATORIO y,
  // como ningún producto se llama «algo», la consulta devolvía cero.
  'algo', 'algun', 'alguna', 'alguno', 'algunos', 'algunas', 'cosa', 'cosas',
  'sirve', 'sirva', 'sirven', 'muestre', 'muestreme', 'deme', 'vender',
  // Verbos del TRABAJO. Nombran para qué es, no qué es: el catálogo escribe
  // «Soldadura PVC», nunca «pegar». Exigirlos como texto es garantizar el cero.
  // Lo que esos verbos sí significan se traduce antes, en `traducirJerga`.
  'pegar', 'pegarle', 'tapar', 'sellar', 'instalar', 'arreglar', 'reparar',
  'conectar', 'sujetar', 'fijar', 'cortar', 'medir', 'limpiar', 'proteger',
  // Unidades de venta que el catálogo no escribe en el nombre.
  'bulto', 'bultos', 'saco', 'sacos', 'pulgada', 'pulgadas',
  'metro', 'metros', 'mts', 'unidad', 'unidades', 'referencia', 'referencias',
  'producto', 'productos', 'articulo', 'articulos', 'marca', 'marcas',
]);

/**
 * Lleva el plural al singular para que ambos encuentren lo mismo.
 *
 * La gente escribe «¿tienen martillos?» y el catálogo dice «Martillo
 * carpintero»: como la comparación es por contenido, buscar el SINGULAR
 * encuentra los dos, y buscar el plural no encuentra ninguno.
 *
 * El `-es` se recorta entero SOLO tras las consonantes que en español lo piden
 * («reflectores» → reflector, «niveles» → nivel). Tras cualquier otra letra el
 * plural es de los de vocal + `s` y hay que quitar solo la `s`: la versión de
 * Aló Móvil recortaba «es» siempre y convertía «guantes» en «guant», que no
 * está contenido en ninguna parte del catálogo.
 *
 * Solo a partir de cinco letras: recortar palabras cortas («gris», «tres»)
 * produce fragmentos que pegan en cualquier parte.
 */
const CONSONANTES_DE_PLURAL_ES = new Set(['l', 'r', 'n', 'd', 'z', 'j', 'y']);

function singular(termino: string): string {
  if (termino.length <= 4) return termino;
  if (termino.endsWith('es') && CONSONANTES_DE_PLURAL_ES.has(termino.at(-3) ?? '')) {
    return termino.slice(0, -2);
  }
  if (termino.endsWith('s')) return termino.slice(0, -1);
  return termino;
}

/**
 * Parte la consulta en los términos que de verdad discriminan.
 *
 * Cada término se exige por separado contra el catálogo (un AND), en vez de
 * comparar la frase entera como una sola cadena. Es la diferencia entre buscar
 * «tubo PVC de media pulgada» —que no está escrito así en ninguna parte— y
 * exigir que el producto contenga «tubo», «pvc» y «1/2», que es lo que la
 * persona quiso decir.
 *
 * Las fracciones y las comillas de pulgada sobreviven al troceado a propósito:
 * en una ferretería la medida ES el producto —`1/2"`, `3/8"`, `N°4`— y partir
 * «1/2» en «1» y «2» hace que la varilla de 1/2 y la de 3/8 pesen lo mismo.
 */
export function terminosDeBusqueda(consulta: string): string[] {
  return normalizar(consulta)
    .replace(/[°º]/g, '')
    .split(/[^a-z0-9/"']+/)
    .map((t) => t.replace(/^[/"']+|[/"']+$/g, ''))
    .filter((t) => t.length > 1 && !RUIDO.has(t))
    .map(singular)
    .slice(0, 6);
}

/**
 * ¿Este término distingue un producto, o solo lo matiza?
 *
 * «50kg», «1/2» o «12» no dicen QUÉ se busca: dicen una medida. Sirven para
 * afinar una búsqueda, no para empezarla — buscar solo «1/2» trae el tubo, el
 * codo, la unión, el registro y la manguera revueltos.
 */
export function esDiscriminante(termino: string): boolean {
  // Medidas: números sueltos, fracciones y números con unidad pegada.
  return !/^\d+(\/\d+)?(kg|gr?|mm|cm|mts?|ml|w|v|a|oz|gal|lb|pulg|")?$/.test(termino);
}

/** Los términos de una consulta que de verdad nombran un producto. */
export function terminosDiscriminantes(consulta: string): string[] {
  return terminosDeBusqueda(consulta).filter(esDiscriminante);
}

/**
 * Patrones para comparar un término contra un catálogo ESCRITO CON TILDES.
 *
 * Aquí se rompe la traducción si uno no se da cuenta: la consulta se normaliza
 * («instalación» → «instalacion») pero el catálogo sigue diciendo «Kit
 * instalación de baño», y Postgres compara byte a byte —`ILIKE` baja
 * mayúsculas, no tildes—. El término normalizado no encuentra NUNCA la palabra
 * acentuada. Con un catálogo en inglés (el de Aló Móvil, de donde viene esto)
 * el fallo no se ve; con uno en español se lleva por delante «instalación»,
 * «eléctrico», «sifón», «grifería» y «metálica».
 *
 * En vez de exigir la extensión `unaccent` —que muchos PostgreSQL
 * administrados no traen activada, y este ERP se despliega donde el cliente
 * diga— se generan variantes con el comodín `_` de LIKE, que vale por un
 * carácter cualquiera: `instalacion` → `inst_lacion`, `instal_cion`,
 * `instalaci_n`… Como en español una palabra lleva a lo sumo UNA tilde, basta
 * con abrir una vocal por variante, y cada patrón sigue siendo tan específico
 * como la palabra entera.
 *
 * Solo se aplica al TEXTO (nombre y categoría). Un SKU o un código de barras no
 * llevan tilde, y abrirlos a comodines solo traería ruido.
 */
export function patronesDeTermino(termino: string): string[] {
  const posiciones = [...termino].flatMap((c, i) => ('aeiou'.includes(c) ? [i] : []));
  if (termino.length < 3 || !posiciones.length) return [termino];
  return [
    termino,
    ...posiciones.slice(0, 5).map((i) => `${termino.slice(0, i)}_${termino.slice(i + 1)}`),
  ];
}

/**
 * Los sinónimos de UNA sola palabra, para poder consultarlos.
 *
 * Solo los de una palabra, y esto es un fallo corregido del original: aplanar
 * también los de varias metía «gris» —de «obra gris»— en la lista, y a partir
 * de ahí «cemento gris» dejaba de exigir «gris» como texto y devolvía también
 * el blanco. Una palabra suelta de una frase no nombra la familia; la frase sí.
 */
const SINONIMOS_PLANOS = new Set(
  Object.values(FAMILIAS)
    .flat()
    .filter((termino) => !termino.includes(' '))
    .flatMap((termino) => terminosDeBusqueda(termino)),
);

/**
 * ¿Esta palabra nombra una FAMILIA en vez de un producto?
 *
 * «plomería» no está escrita en ningún nombre del catálogo: se traduce a la
 * categoría Fontanería. Exigirla ADEMÁS como texto —que es lo que pasaba— hace
 * que la consulta no encuentre nada, porque ningún producto se llama así. Quien
 * arma la consulta debe quitarlas de los términos textuales y dejar que las
 * cubra el filtro de categoría.
 */
export function esSinonimoDeFamilia(termino: string): boolean {
  return SINONIMOS_PLANOS.has(termino);
}

/**
 * Nombres de categoría que valen para una familia, ya normalizados.
 *
 * Aquí termina la traducción: la familia `fontaneria` la resuelve quien tenga
 * la base delante contra sus categorías reales. Se compara por CONTENIDO en
 * ambos sentidos («fontaneria» ↔ «fontaneria y baños») para que renombrar una
 * categoría no rompa la tabla.
 */
export function nombresDeFamilia(familia: string): string[] {
  const alias: Record<string, string[]> = {
    construccion: ['construccion'],
    herramientas: ['herramienta'],
    fontaneria: ['fontaneria', 'plomeria'],
    electricos: ['electrico', 'iluminacion'],
    pinturas: ['pintura'],
    tornilleria: ['tornilleria'],
    seguridad: ['seguridad'],
  };
  return alias[familia] ?? [familia];
}
