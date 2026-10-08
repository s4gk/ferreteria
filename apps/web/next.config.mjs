/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Transpila los paquetes del monorepo consumidos como código fuente.
  transpilePackages: ['@ferreteria/ui', '@ferreteria/shared'],
  // Proxy mismo-origen hacia la API: el navegador llama a /api/* (relativo) y
  // Next lo reenvía al backend NestJS local. Evita exponer el puerto :4110 y
  // elimina CORS; funciona igual detrás de túnel o de proxy reverso en 80/443.
  async rewrites() {
    const apiOrigin = process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:4110';
    return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }];
  },
};

export default nextConfig;
