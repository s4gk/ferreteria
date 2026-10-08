/**
 * Genera el PDF de una cotización SIN dependencias externas.
 *
 * Por qué a mano y no con `pdfkit`: `@s4gk/wa-agent` está declarado como
 * dependencia de git (`github:s4gk/wa-agent#v1.12.1`), así que cualquier
 * `pnpm add` re-resuelve el árbol y muere en `git ls-remote` si la máquina no
 * tiene la clave SSH del repo. Un PDF de una cotización es texto y rayas: sale
 * más barato escribirlo que dejar el despliegue atado a eso.
 *
 * Se usan las fuentes base-14 (Helvetica), que TODO lector trae incorporadas —no
 * hay que embeber nada— con `WinAnsiEncoding`, que es lo que hace que «Ferretería»
 * y «N° 4» salgan con sus tildes en vez de con símbolos raros.
 */

/** Página carta en puntos (Colombia factura en carta, no en A4). */
const ANCHO = 612;
const ALTO = 792;
const MARGEN = 50;
const DERECHA = ANCHO - MARGEN;

/**
 * Anchos de Helvetica en milésimas de em, para poder alinear importes a la
 * derecha. Sin esto las columnas de dinero quedan en diagonal.
 */
const ANCHOS: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, $: 556, '%': 889, '&': 667, "'": 191,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556,
  ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556, '@': 1015,
  A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278, J: 500,
  K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667, T: 611,
  U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611,
  '[': 278, '\\': 278, ']': 278, '^': 469, _: 556, '`': 333,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222,
  k: 500, l: 222, m: 833, n: 556, o: 556, p: 556, q: 556, r: 333, s: 500, t: 278,
  u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
  '{': 334, '|': 260, '}': 334, '~': 584,
  // Acentuadas frecuentes en español: mismo ancho que su letra base.
  á: 556, é: 556, í: 222, ó: 556, ú: 556, ñ: 556, ü: 556,
  Á: 667, É: 667, Í: 278, Ó: 778, Ú: 722, Ñ: 722,
  '°': 400, º: 365, '¿': 556, '¡': 278,
};

function anchoTexto(texto: string, tam: number): number {
  let total = 0;
  for (const ch of texto) total += ANCHOS[ch] ?? 556;
  return (total / 1000) * tam;
}

/**
 * Pasa el texto a los bytes que espera WinAnsiEncoding (cp1252 ≈ latin-1) y
 * escapa lo que en un PDF es sintaxis. Lo que no existe en cp1252 se
 * translitera en vez de romper el archivo.
 */
const TRANSLITERA: Record<string, string> = { '—': '-', '–': '-', '“': '"', '”': '"', '‘': "'", '’': "'", '…': '...', ' ': ' ' };

function textoPdf(texto: string): string {
  const limpio = [...(texto ?? '')]
    .map((ch) => TRANSLITERA[ch] ?? ch)
    .map((ch) => (ch.charCodeAt(0) <= 0xff ? ch : '?'))
    .join('');
  return limpio.replace(/([\\()])/g, '\\$1');
}

/** Recorta un texto para que quepa en `max` puntos, con puntos suspensivos. */
function recortar(texto: string, max: number, tam: number): string {
  if (anchoTexto(texto, tam) <= max) return texto;
  let corte = texto;
  while (corte.length > 1 && anchoTexto(`${corte}...`, tam) > max) corte = corte.slice(0, -1);
  return `${corte}...`;
}

/** Acumula los operadores de dibujo de UNA página. */
class Lienzo {
  private readonly ops: string[] = [];

  texto(x: number, y: number, valor: string, tam = 10, negrita = false, gris = 0): this {
    this.ops.push(
      `BT ${gris} g /${negrita ? 'F2' : 'F1'} ${tam} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${textoPdf(valor)}) Tj ET`,
    );
    return this;
  }

  /** Texto pegado a la derecha de `x` (para importes y cantidades). */
  textoDerecha(x: number, y: number, valor: string, tam = 10, negrita = false, gris = 0): this {
    return this.texto(x - anchoTexto(valor, tam), y, valor, tam, negrita, gris);
  }

  linea(x1: number, y1: number, x2: number, y2: number, grosor = 0.5, gris = 0.7): this {
    this.ops.push(
      `${gris} G ${grosor} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`,
    );
    return this;
  }

  rectangulo(x: number, y: number, ancho: number, alto: number, gris = 0.93): this {
    this.ops.push(`${gris} g ${x.toFixed(2)} ${y.toFixed(2)} ${ancho.toFixed(2)} ${alto.toFixed(2)} re f`);
    return this;
  }

  contenido(): string {
    return this.ops.join('\n');
  }
}

/** Ensambla las páginas en un PDF válido (objetos + xref + trailer). */
function ensamblar(paginas: Lienzo[]): Buffer {
  const objetos: string[] = [];
  const nPaginas = paginas.length;
  // 1 catálogo · 2 páginas · 3..(2+n) páginas · luego un contenido por página · 2 fuentes
  const idContenido = (i: number) => 3 + nPaginas + i;
  const idFuenteNormal = 3 + nPaginas * 2;
  const idFuenteNegrita = idFuenteNormal + 1;

  objetos.push('<< /Type /Catalog /Pages 2 0 R >>');
  objetos.push(
    `<< /Type /Pages /Kids [${paginas.map((_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${nPaginas} >>`,
  );
  paginas.forEach((_, i) => {
    objetos.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ANCHO} ${ALTO}] ` +
        `/Resources << /Font << /F1 ${idFuenteNormal} 0 R /F2 ${idFuenteNegrita} 0 R >> >> ` +
        `/Contents ${idContenido(i)} 0 R >>`,
    );
  });
  paginas.forEach((p) => {
    const flujo = p.contenido();
    objetos.push(`<< /Length ${Buffer.byteLength(flujo, 'latin1')} >>\nstream\n${flujo}\nendstream`);
  });
  objetos.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objetos.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objetos.forEach((cuerpo, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${cuerpo}\nendobj\n`;
  });

  const inicioXref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

// ── Datos de entrada ────────────────────────────────────────────────────────

export interface EmpresaPdf {
  razonSocial: string;
  nit: string;
  dv?: string | null;
  direccion?: string | null;
  telefono?: string | null;
  email?: string | null;
}

export interface LineaPdf {
  descripcion: string;
  sku?: string | null;
  cantidad: number;
  precioUnitario: number;
  descuento: number;
  ivaPct: number;
  /** Base + IVA de la línea, ya calculado por el servicio. */
  total: number;
}

export interface CotizacionPdf {
  numero: string;
  creadaEn: Date;
  validaHasta: Date;
  cliente?: string | null;
  empresa: EmpresaPdf;
  lineas: LineaPdf[];
  subtotal: number;
  descuentoTotal: number;
  ivaTotal: number;
  total: number;
}

/** Pesos colombianos, como en el resto del sistema: $ 45.000 */
function cop(n: number): string {
  return `$ ${Math.round(n).toLocaleString('es-CO')}`;
}

function fecha(d: Date): string {
  return d.toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

// ── Documento ───────────────────────────────────────────────────────────────

const COL_CANT = 350;
const COL_UNIT = 430;
const COL_IVA = 470;
const FILA_ALTO = 16;
const Y_MINIMO = 120; // por debajo de esto, se pasa a otra página

/** Encabeza una página y devuelve la `y` donde empieza el contenido. */
function encabezado(c: Lienzo, cot: CotizacionPdf, pagina: number, total: number): number {
  const e = cot.empresa;
  let y = ALTO - MARGEN;

  c.texto(MARGEN, y, e.razonSocial, 15, true);
  y -= 14;
  c.texto(MARGEN, y, `NIT ${e.nit}${e.dv ? `-${e.dv}` : ''}`, 9, false, 0.35);
  y -= 11;
  if (e.direccion) {
    c.texto(MARGEN, y, e.direccion, 9, false, 0.35);
    y -= 11;
  }
  const contacto = [e.telefono, e.email].filter(Boolean).join('  ·  ');
  if (contacto) {
    c.texto(MARGEN, y, contacto, 9, false, 0.35);
    y -= 11;
  }

  // Bloque del documento, arriba a la derecha.
  let yd = ALTO - MARGEN;
  c.textoDerecha(DERECHA, yd, 'COTIZACIÓN', 15, true);
  yd -= 15;
  c.textoDerecha(DERECHA, yd, cot.numero, 12, true);
  yd -= 13;
  c.textoDerecha(DERECHA, yd, `Fecha: ${fecha(cot.creadaEn)}`, 9, false, 0.35);
  yd -= 11;
  c.textoDerecha(DERECHA, yd, `Válida hasta: ${fecha(cot.validaHasta)}`, 9, false, 0.35);
  if (total > 1) {
    yd -= 11;
    c.textoDerecha(DERECHA, yd, `Página ${pagina} de ${total}`, 9, false, 0.35);
  }

  y = Math.min(y, yd) - 14;
  c.linea(MARGEN, y, DERECHA, y, 1, 0.6);
  y -= 20;

  c.texto(MARGEN, y, 'Cliente:', 10, true);
  c.texto(MARGEN + 48, y, cot.cliente || 'Consumidor final', 10);
  y -= 22;

  // Cabecera de la tabla.
  c.rectangulo(MARGEN, y - 5, DERECHA - MARGEN, FILA_ALTO);
  c.texto(MARGEN + 4, y, 'Descripción', 9, true);
  c.textoDerecha(COL_CANT, y, 'Cant.', 9, true);
  c.textoDerecha(COL_UNIT + 30, y, 'V. unitario', 9, true);
  c.textoDerecha(COL_IVA + 40, y, 'IVA', 9, true);
  c.textoDerecha(DERECHA - 4, y, 'Total', 9, true);
  return y - FILA_ALTO - 2;
}

/** Pie con validez y la advertencia de que una cotización no reserva stock. */
function pie(c: Lienzo, cot: CotizacionPdf): void {
  const y = MARGEN + 26;
  c.linea(MARGEN, y + 14, DERECHA, y + 14, 0.5, 0.8);
  c.texto(
    MARGEN,
    y,
    `Precios en pesos colombianos, válidos hasta el ${fecha(cot.validaHasta)}.`,
    8,
    false,
    0.45,
  );
  c.texto(
    MARGEN,
    y - 10,
    'Esta cotización no aparta mercancía: la disponibilidad se confirma al facturar.',
    8,
    false,
    0.45,
  );
}

/**
 * Construye el PDF completo. Devuelve el buffer listo para adjuntar a WhatsApp
 * o para descargar desde el ERP.
 */
export function construirPdfCotizacion(cot: CotizacionPdf): Buffer {
  const paginas: Lienzo[] = [];
  let c = new Lienzo();
  paginas.push(c);

  // Primera pasada: repartir las líneas en páginas para saber cuántas van.
  const porPagina: LineaPdf[][] = [];
  {
    let actual: LineaPdf[] = [];
    porPagina.push(actual);
    let y = ALTO - 260; // altura aproximada tras el encabezado
    for (const l of cot.lineas) {
      if (y < Y_MINIMO) {
        actual = [];
        porPagina.push(actual);
        y = ALTO - 260;
      }
      actual.push(l);
      y -= FILA_ALTO;
    }
  }

  const totalPaginas = porPagina.length;
  porPagina.forEach((lineas, idx) => {
    if (idx > 0) {
      c = new Lienzo();
      paginas.push(c);
    }
    let y = encabezado(c, cot, idx + 1, totalPaginas);

    lineas.forEach((l, i) => {
      const nombre = l.sku ? `${l.descripcion}  (${l.sku})` : l.descripcion;
      if (i % 2 === 1) c.rectangulo(MARGEN, y - 4, DERECHA - MARGEN, FILA_ALTO, 0.97);
      c.texto(MARGEN + 4, y, recortar(nombre, COL_CANT - MARGEN - 45, 9), 9);
      c.textoDerecha(COL_CANT, y, `${l.cantidad}`, 9);
      c.textoDerecha(COL_UNIT + 30, y, cop(l.precioUnitario), 9);
      c.textoDerecha(COL_IVA + 40, y, `${l.ivaPct}%`, 9);
      c.textoDerecha(DERECHA - 4, y, cop(l.total), 9);
      y -= FILA_ALTO;
    });

    // Los totales van solo en la última página.
    if (idx === totalPaginas - 1) {
      y -= 6;
      c.linea(COL_UNIT - 40, y + 8, DERECHA, y + 8, 0.5, 0.7);
      const fila = (etiqueta: string, valor: string, negrita = false, tam = 10) => {
        c.textoDerecha(DERECHA - 90, y, etiqueta, tam, negrita, negrita ? 0 : 0.35);
        c.textoDerecha(DERECHA - 4, y, valor, tam, negrita);
        y -= 15;
      };
      fila('Subtotal', cop(cot.subtotal));
      if (cot.descuentoTotal > 0) fila('Descuento', `- ${cop(cot.descuentoTotal)}`);
      fila('IVA', cop(cot.ivaTotal));
      y -= 2;
      c.linea(DERECHA - 190, y + 12, DERECHA, y + 12, 0.8, 0.4);
      fila('TOTAL', cop(cot.total), true, 12);
    }

    pie(c, cot);
  });

  return ensamblar(paginas);
}
