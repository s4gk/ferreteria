import { Activar2faGate } from "@/components/Activar2faGate";
import { CambiarPasswordGate } from "@/components/CambiarPasswordGate";
import { Sidebar } from "@/components/Sidebar";
import { TopNav } from "@/components/TopNav";

/**
 * Shell de la aplicación: rail de Sidebar + barra TopNav + contenido. Envuelve
 * todas las rutas autenticadas (el middleware del edge gestiona el redirect a
 * /login cuando no hay sesión).
 */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen overflow-hidden bg-canvas">
      <Sidebar />
      <div className="flex flex-1 flex-col overflow-hidden">
        <TopNav />
        <main className="flex flex-1 flex-col gap-5 overflow-y-auto p-4 md:p-6">{children}</main>
      </div>
      {/* Orden intencional: primero la clave propia, después el segundo factor. */}
      <CambiarPasswordGate />
      <Activar2faGate />
    </div>
  );
}
