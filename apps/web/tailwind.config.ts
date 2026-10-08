import type { Config } from 'tailwindcss';
import preset from '@ferreteria/config/tailwind.preset';

const config: Config = {
  presets: [preset],
  content: [
    './src/**/*.{ts,tsx}',
    // Incluye los componentes del paquete ui para que Tailwind genere sus clases.
    '../../packages/ui/src/**/*.{ts,tsx}',
  ],
};

export default config;
