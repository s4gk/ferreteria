import sharp from "sharp";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Favicon / app icon: azul de marca (--color-brand #2563eb) con la llave (wrench
// de lucide) en blanco — coincide con el logo del login (bg-brand + Icon wrench).
const BRAND = "#2563eb";
const SIZE = 256;
const RADIUS = 56;

// Trazo del icono "wrench" de lucide-react (viewBox 0 0 24 24).
const WRENCH =
  "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z";

// Centrar el icono de 24u escalado a 128px dentro del lienzo de 256px.
const ICON = 128;
const scale = ICON / 24;
const offset = (SIZE - ICON) / 2;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
  <rect width="${SIZE}" height="${SIZE}" rx="${RADIUS}" ry="${RADIUS}" fill="${BRAND}"/>
  <g transform="translate(${offset} ${offset}) scale(${scale})"
     fill="none" stroke="#ffffff" stroke-width="2"
     stroke-linecap="round" stroke-linejoin="round">
    <path d="${WRENCH}"/>
  </g>
</svg>`;

const buf = Buffer.from(svg);

await sharp(buf).png().toFile(path.resolve(__dirname, "../src/app/icon.png"));
console.log("saved src/app/icon.png (256x256, brand blue wrench)");

// PNG grande reutilizable como marca del login si se quisiera usar como <Image>.
await sharp(buf).resize(512, 512).png().toFile(path.resolve(__dirname, "../public/logo-mark.png"));
console.log("saved public/logo-mark.png (512x512)");
console.log("done");
