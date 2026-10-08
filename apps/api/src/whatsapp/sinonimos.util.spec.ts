import {
  esDiscriminante,
  patronesDeTermino,
  esSinonimoDeFamilia,
  familiasSugeridas,
  normalizar,
  terminosDeBusqueda,
  terminosDiscriminantes,
  traducirJerga,
} from './sinonimos.util';

/**
 * Lo que se prueba aquí no es una utilidad de texto: es la diferencia entre
 * contestar «no manejamos eso» y vender. Cada caso salió de una pregunta que un
 * cliente hace de verdad en un mostrador de ferretería.
 */
describe('sinónimos del catálogo · cómo pregunta el cliente', () => {
  describe('familias', () => {
    it('traduce el oficio a la familia del catálogo', () => {
      expect(familiasSugeridas('necesito algo de plomería')).toEqual(['fontaneria']);
      expect(familiasSugeridas('material eléctrico')).toEqual(['electricos']);
      expect(familiasSugeridas('elementos de protección personal')).toEqual(['seguridad']);
    });

    it('entiende la frase entera, no la palabra suelta', () => {
      // Nadie escribe «fontanería» a secas: lo mete dentro de una pregunta.
      expect(familiasSugeridas('¿qué tienen para la plomería del baño?')).toContain('fontaneria');
    });

    it('exige palabra completa: «luz» no puede activarse dentro de «lija»', () => {
      expect(familiasSugeridas('lija para pared')).toEqual([]);
      expect(familiasSugeridas('bombillo luz blanca')).toEqual(['electricos']);
    });

    it('no confunde un producto con su familia', () => {
      // «cemento» nombra referencias concretas; si fuera familia, pedir cemento
      // arrastraría las treinta y una de construcción.
      expect(familiasSugeridas('cemento gris')).toEqual([]);
    });

    it('devuelve vacío cuando no hay nada que traducir', () => {
      expect(familiasSugeridas('')).toEqual([]);
      expect(familiasSugeridas('taladro percutor')).toEqual([]);
    });
  });

  describe('términos', () => {
    it('quita el ruido de mostrador y deja lo que discrimina', () => {
      expect(terminosDeBusqueda('¿cuánto vale el bulto de cemento gris?')).toEqual([
        'cemento',
        'gris',
      ]);
    });

    it('conserva la medida, que en ferretería ES el producto', () => {
      // Partir «1/2» en «1» y «2» hace que la varilla de 1/2 y la de 3/8 pesen
      // lo mismo en la comparación.
      expect(terminosDeBusqueda('tubo pvc de 1/2"')).toEqual(['tubo', 'pvc', '1/2']);
      expect(terminosDeBusqueda('varilla de 3/8')).toEqual(['varilla', '3/8']);
    });

    it('busca el singular para que el plural encuentre lo mismo', () => {
      // El catálogo dice «Martillo carpintero»; el cliente escribe «martillos».
      expect(terminosDeBusqueda('martillos')).toEqual(['martillo']);
      expect(terminosDeBusqueda('guantes')).toEqual(['guante']);
    });

    it('normaliza tildes: la gente escribe sin ellas', () => {
      expect(normalizar('Eléctricos')).toBe('electricos');
      expect(terminosDeBusqueda('flexómetro')).toEqual(terminosDeBusqueda('flexometro'));
    });

    it('descarta los términos de una sola letra', () => {
      expect(terminosDeBusqueda('a b cemento')).toEqual(['cemento']);
    });
  });

  describe('medidas', () => {
    it('una medida sola no nombra un producto', () => {
      expect(esDiscriminante('1/2')).toBe(false);
      expect(esDiscriminante('50kg')).toBe(false);
      expect(esDiscriminante('12')).toBe(false);
      expect(esDiscriminante('20a')).toBe(false);
    });

    it('un nombre sí', () => {
      expect(esDiscriminante('cemento')).toBe(true);
      expect(esDiscriminante('pvc')).toBe(true);
      expect(esDiscriminante('thhn')).toBe(true);
    });

    it('«el de 1/2» no se sostiene sola: no queda ningún término que nombre algo', () => {
      expect(terminosDiscriminantes('el de 1/2')).toEqual([]);
      expect(terminosDiscriminantes('tubo de 1/2')).toEqual(['tubo']);
    });
  });

  describe('tildes del catálogo', () => {
    it('abre una vocal por variante para alcanzar la palabra acentuada', () => {
      // El cliente escribe «instalacion»; el catálogo dice «instalación». Sin
      // esto, `Kit instalación de baño` no aparece nunca.
      const patrones = patronesDeTermino('instalacion');
      expect(patrones[0]).toBe('instalacion');
      expect(patrones).toContain('instalaci_n');
      expect(patrones).toContain('inst_lacion');
    });

    it('deja en paz lo que no tiene vocales o es muy corto', () => {
      expect(patronesDeTermino('pvc')).toEqual(['pvc']);
      expect(patronesDeTermino('12')).toEqual(['12']);
    });

    it('cada patrón sigue siendo la palabra completa, no un fragmento', () => {
      for (const p of patronesDeTermino('electrico')) {
        expect(p).toHaveLength('electrico'.length);
      }
    });
  });

  describe('sinónimos como texto', () => {
    it('la palabra de familia no se exige además como texto', () => {
      // Ningún producto se llama «plomería»: exigirla como texto devuelve cero.
      expect(esSinonimoDeFamilia('plomeria')).toBe(true);
      expect(esSinonimoDeFamilia('cemento')).toBe(false);
    });

    it('una palabra suelta de un sinónimo de varias NO es sinónimo', () => {
      // «obra gris» es una familia; «gris» es un color que distingue un
      // producto. Aplanar la frase hacía que «cemento gris» trajera el blanco.
      expect(esSinonimoDeFamilia('gris')).toBe(false);
      expect(esSinonimoDeFamilia('personal')).toBe(false);
      expect(esSinonimoDeFamilia('material')).toBe(false);
      // Y los de una sola palabra siguen siéndolo.
      expect(esSinonimoDeFamilia('electrico')).toBe(true);
    });
  });
  describe('jerga del mostrador', () => {
    it('traduce el TRABAJO al nombre del catálogo', () => {
      // El caso que abrió la tabla: se tenían dos referencias de soldadura PVC
      // en existencia y la búsqueda devolvía cero porque exigía «pegar».
      expect(traducirJerga('necesito algo para pegar tubo de pvc')).toEqual({
        consulta: 'necesito algo para soldadura pvc',
        comoCatalogo: ['soldadura pvc'],
      });
      expect(traducirJerga('para pegar ceramica').consulta).toContain('pegante ceramico');
      expect(traducirJerga('tapar unas goteras').consulta).toContain('impermeabilizante');
    });

    it('entiende la palabra de otra región', () => {
      // Aquí se dice puntilla y chazo; quien llegó de afuera pide clavo y
      // tarugo, y compra exactamente lo mismo.
      expect(traducirJerga('clavos de 2 pulgadas').consulta).toBe('puntilla de 2 pulgadas');
      expect(traducirJerga('tarugos').comoCatalogo).toEqual(['chazo']);
      expect(traducirJerga('un apagador sencillo').consulta).toBe('un interruptor sencillo');
      expect(traducirJerga('desarmador de estrella').consulta).toBe('destornillador de estrella');
    });

    it('traduce la marca que se volvió nombre común', () => {
      expect(traducirJerga('colbon').comoCatalogo).toEqual(['pegante madera']);
      expect(traducirJerga('teja de eternit').consulta).toBe('teja de teja fibrocemento');
      expect(traducirJerga('un galon de varsol').consulta).toBe('un galon de thinner');
    });

    it('REEMPLAZA lo que casó en vez de añadirlo', () => {
      // Si «tubo» sobreviviera en la consulta se exigiría contra «Soldadura
      // PVC», que no lo contiene, y el resultado volvería a ser cero.
      expect(traducirJerga('pegante para tubo').consulta).not.toContain('tubo');
    });

    it('«pintura para rejas» es esmalte, no varilla', () => {
      // La regla del hierro va después de la de pintura a propósito: si
      // corriera antes, «pintura para hierro» buscaría varillas.
      expect(traducirJerga('pintura para rejas').comoCatalogo).toEqual(['esmalte']);
      expect(traducirJerga('pintura para hierro').comoCatalogo).toEqual(['esmalte']);
      expect(traducirJerga('hierro de 1/2').comoCatalogo).toEqual(['varilla']);
    });

    it('no toca lo que ya está dicho con las palabras del catálogo', () => {
      expect(traducirJerga('cemento gris 50kg')).toEqual({
        consulta: 'cemento gris 50kg',
        comoCatalogo: [],
      });
      expect(traducirJerga('taladro percutor').comoCatalogo).toEqual([]);
    });
  });

  describe('rellenos y verbos', () => {
    it('«algo» no puede exigirse como producto', () => {
      // Entraba como término OBLIGATORIO y ningún producto se llama «algo»:
      // bastaba con abrir la pregunta así para no encontrar nada.
      expect(terminosDeBusqueda('algo de cemento')).toEqual(['cemento']);
      expect(terminosDeBusqueda('alguna cosa para el baño')).toEqual(['bano']);
    });

    it('el verbo del trabajo no es un producto', () => {
      // Ningún nombre del catálogo contiene «pegar», «tapar» ni «cortar». Lo
      // que esos verbos significan lo resuelve antes `traducirJerga`.
      expect(terminosDeBusqueda('disco para cortar metal')).toEqual(['disco', 'metal']);
      expect(terminosDeBusqueda('algo para sellar la ventana')).toEqual(['ventana']);
    });
  });
});
