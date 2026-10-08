import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@ferreteria/ui';
import { Boxes, ShoppingCart, Truck, Wrench } from 'lucide-react';

const modulos = [
  { href: '/pos', titulo: 'Punto de Venta', desc: 'Facturación keyboard-first', icon: ShoppingCart },
  { href: '/inventario', titulo: 'Inventario', desc: 'Kardex, multi-bodega, UDM', icon: Boxes },
  { href: '/logistica', titulo: 'Logística', desc: 'Rutas y despachos', icon: Truck },
  { href: '/servicios', titulo: 'Servicios', desc: 'Órdenes de trabajo y RMA', icon: Wrench },
];

export default function DashboardPage() {
  return (
    <main className="container py-10">
      <header className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight">Ferretería ERP</h1>
        <p className="text-muted-foreground">Panel de gestión interna · single-tenant</p>
      </header>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {modulos.map((m) => {
          const Icon = m.icon;
          return (
            <Link key={m.href} href={m.href}>
              <Card className="h-full transition-colors hover:border-primary">
                <CardHeader>
                  <Icon className="h-6 w-6 text-primary" />
                  <CardTitle>{m.titulo}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground">{m.desc}</p>
                </CardContent>
              </Card>
            </Link>
          );
        })}
      </div>
    </main>
  );
}
