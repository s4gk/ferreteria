import { createHmac, randomBytes } from 'node:crypto';

/**
 * TOTP (RFC 6238) sin dependencias, compatible con Google Authenticator,
 * Authy, Microsoft Authenticator, etc. (SHA-1, 6 dígitos, periodo 30s).
 */

const ALFABETO_BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIODO = 30;
const DIGITOS = 6;

/** Genera un secreto nuevo (20 bytes) en Base32 para el authenticator. */
export function generarSecretoTotp(): string {
  return base32Encode(randomBytes(20));
}

/** URI otpauth:// que el authenticator lee del QR. */
export function otpauthUri(secret: string, cuenta: string, emisor: string): string {
  const label = encodeURIComponent(`${emisor}:${cuenta}`);
  const params = new URLSearchParams({
    secret,
    issuer: emisor,
    algorithm: 'SHA1',
    digits: String(DIGITOS),
    period: String(PERIODO),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * Verifica un código de 6 dígitos contra el secreto. Acepta una ventana de
 * ±1 paso (±30s) para tolerar desfase de reloj.
 */
export function verificarTotp(secret: string, codigo: string, ventana = 1): boolean {
  const limpio = (codigo || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(limpio)) return false;
  const paso = Math.floor(Date.now() / 1000 / PERIODO);
  for (let i = -ventana; i <= ventana; i++) {
    if (generarCodigo(secret, paso + i) === limpio) return true;
  }
  return false;
}

/** HOTP para un contador dado → string de 6 dígitos con padding. */
function generarCodigo(secret: string, contador: number): string {
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  // contador de 64 bits big-endian (los <2^32 caben en la mitad baja).
  buf.writeUInt32BE(Math.floor(contador / 2 ** 32), 0);
  buf.writeUInt32BE(contador >>> 0, 4);
  const hmac = createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const bin =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return (bin % 10 ** DIGITOS).toString().padStart(DIGITOS, '0');
}

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALFABETO_BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALFABETO_BASE32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str: string): Buffer {
  const limpio = str.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const c of limpio) {
    const idx = ALFABETO_BASE32.indexOf(c);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
