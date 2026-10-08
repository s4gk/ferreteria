/**
 * Cliente API tipado mínimo hacia el backend NestJS.
 * Maneja el bearer token y refresco básico. (Se ampliará por fase.)
 */
// Vacío por defecto => llamadas relativas (/api/...) servidas por el mismo
// origen del web vía el rewrite de next.config (proxy a NestJS). Se puede
// forzar un origen absoluto con NEXT_PUBLIC_API_URL si hace falta.
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? '';

export interface ProductoBusqueda {
  id: string;
  sku: string;
  nombre: string;
  codigoBarras: string | null;
  udms: Array<{ id: string; udmId: string; factor: string; esBase: boolean; udm: { codigo: string; nombre: string } }>;
}

async function request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const res = await fetch(`${API_URL}/api${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API ${res.status}: ${body}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  login: (email: string, password: string) =>
    request<{ accessToken: string; refreshToken: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  buscarProductos: (q: string, token: string) =>
    request<ProductoBusqueda[]>(`/inventario/productos/buscar?q=${encodeURIComponent(q)}`, {}, token),

  health: () => request<{ status: string; db: string }>('/health'),
};
