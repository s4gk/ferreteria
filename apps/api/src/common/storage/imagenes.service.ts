import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { existsSync } from 'fs';
import { mkdir, readFile, unlink, writeFile } from 'fs/promises';
import { randomUUID } from 'crypto';
import { homedir } from 'os';
import { extname, join, resolve, sep } from 'path';

/**
 * Fotos de producto en disco.
 *
 * El binario NO va en la base: un dump con las fotos dentro convierte un
 * respaldo de 800 KB en uno de cientos de megas, y el respaldo se hace cada
 * hora. En la tabla solo queda el NOMBRE del archivo (`producto.imagen_archivo`).
 *
 * Reglas que hacen que esto sea seguro:
 *  · El nombre en disco lo generamos nosotros (UUID + extensión de una lista
 *    blanca). El nombre que manda el cliente no se usa para escribir: si se
 *    usara, `../../.ssh/authorized_keys` sería un archivo válido.
 *  · Se valida el tipo declarado Y la extensión, y se comprueba la FIRMA de los
 *    bytes: el `mimetype` de una subida lo pone el cliente y se puede mentir.
 *  · Al leer se comprueba que la ruta resuelta siga dentro del directorio base.
 *
 * ⚠️ Estas fotos NO entran en el respaldo de la base (`scripts/backup-db.sh`
 * hace `pg_dump`). Si el directorio se pierde, los productos quedan sin foto
 * aunque la base esté intacta — hay que respaldar la carpeta aparte.
 */

/** Tope por archivo. El frontend ya reduce a ~400 px, así que esto es la red. */
const TOPE_BYTES = 2 * 1024 * 1024;

/** Tipos aceptados y su extensión en disco. Ampliar con criterio. */
const TIPOS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

/**
 * Primeros bytes de cada formato. Se comprueban porque el `mimetype` viene del
 * navegador: alguien puede subir un ejecutable diciendo que es un JPEG.
 */
function tipoRealDe(bytes: Buffer): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

@Injectable()
export class ImagenesService {
  private readonly logger = new Logger(ImagenesService.name);
  /** Fuera del repo a propósito: un `git clean` o un despliegue no debe borrar las fotos. */
  private readonly base =
    process.env.IMAGENES_DIR ?? join(homedir(), '.local', 'ferreteria-imagenes');

  private async asegurarDirectorio() {
    if (!existsSync(this.base)) await mkdir(this.base, { recursive: true, mode: 0o750 });
  }

  /** Guarda los bytes y devuelve el nombre con el que quedó en disco. */
  async guardar(archivo: { originalname?: string; mimetype?: string; size?: number; buffer: Buffer }): Promise<string> {
    const bytes = archivo.buffer;
    if (!bytes?.length) throw new BadRequestException('El archivo llegó vacío');
    if (bytes.length > TOPE_BYTES) {
      throw new BadRequestException(
        `La imagen pesa ${(bytes.length / 1024 / 1024).toFixed(1)} MB y el tope es 2 MB`,
      );
    }

    // Manda la firma, no lo que diga el cliente.
    const tipo = tipoRealDe(bytes);
    if (!tipo) {
      throw new BadRequestException('Eso no es una imagen JPG, PNG ni WEBP');
    }
    if (archivo.mimetype && archivo.mimetype !== tipo) {
      this.logger.warn(`Subida con mimetype ${archivo.mimetype} pero los bytes son ${tipo}`);
    }

    await this.asegurarDirectorio();
    const nombre = `${randomUUID()}${TIPOS[tipo]}`;
    await writeFile(join(this.base, nombre), bytes, { mode: 0o640 });
    return nombre;
  }

  /** Bytes y tipo de una foto ya guardada. */
  async leer(nombre: string): Promise<{ bytes: Buffer; tipo: string }> {
    const ruta = this.rutaSegura(nombre);
    if (!existsSync(ruta)) throw new NotFoundException('La imagen ya no está en disco');
    const ext = extname(ruta).toLowerCase();
    const tipo = Object.entries(TIPOS).find(([, e]) => e === ext)?.[0] ?? 'application/octet-stream';
    return { bytes: await readFile(ruta), tipo };
  }

  /** Borra sin protestar si ya no estaba: al reemplazar una foto no importa. */
  async borrar(nombre: string | null | undefined) {
    if (!nombre) return;
    try {
      await unlink(this.rutaSegura(nombre));
    } catch {
      // Puede no existir (borrado a mano, disco restaurado): no es un error
      // para quien está cambiando la foto de un producto.
    }
  }

  /**
   * Ruta absoluta comprobando que no se salga del directorio base.
   *
   * El nombre viene de la base de datos, no del usuario, pero se comprueba
   * igual: el día que alguien pueda escribir ahí —una importación, un script—
   * esto es lo único que impide leer `../../.env`.
   */
  private rutaSegura(nombre: string): string {
    const ruta = resolve(this.base, nombre);
    if (ruta !== resolve(this.base, nombre.replace(/^[/\\]+/, '')) || !ruta.startsWith(resolve(this.base) + sep)) {
      throw new BadRequestException('Nombre de imagen inválido');
    }
    return ruta;
  }
}
