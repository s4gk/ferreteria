'use client';

import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle, Input } from '@ferreteria/ui';
import { api, type ProductoBusqueda } from '@/lib/api';

/**
 * Shell del POS keyboard-first (Fase 1).
 * Búsqueda predictiva con debounce; foco permanente en el campo de búsqueda.
 * (La sesión/token se integrará con el flujo de login; aquí demo de búsqueda.)
 */
export default function PosPage() {
  const [q, setQ] = useState('');
  const [resultados, setResultados] = useState<ProductoBusqueda[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!q) {
      setResultados([]);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const token = localStorage.getItem('accessToken') ?? '';
        setResultados(await api.buscarProductos(q, token));
        setError(null);
      } catch (e) {
        setError((e as Error).message);
      }
    }, 150); // objetivo <250ms
    return () => clearTimeout(t);
  }, [q]);

  return (
    <main className="container py-6">
      <h1 className="mb-4 text-2xl font-bold">Punto de Venta</h1>
      <Input
        ref={inputRef}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Buscar producto por nombre, SKU o código de barras…"
        className="mb-4 h-12 text-lg"
      />
      {error && <p className="mb-4 text-sm text-destructive">{error}</p>}
      <div className="grid gap-2">
        {resultados.map((p) => (
          <Card key={p.id}>
            <CardHeader className="flex-row items-center justify-between py-3">
              <CardTitle className="text-base">{p.nombre}</CardTitle>
              <span className="text-sm text-muted-foreground">{p.sku}</span>
            </CardHeader>
            <CardContent className="py-2 text-sm text-muted-foreground">
              UDM: {p.udms.map((u) => u.udm.codigo).join(', ')}
            </CardContent>
          </Card>
        ))}
      </div>
    </main>
  );
}
