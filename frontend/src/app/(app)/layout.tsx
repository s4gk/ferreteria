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
    // En escritorio el menú y la barra superior flotan como paneles de vidrio
    // sobre el fondo de color (márgenes lg:p-3 / lg:gap-3).
    <div className="flex h-screen overflow-hidden lg:gap-3 lg:p-3">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopNav />
        <main className="flex flex-1 flex-col gap-5 overflow-y-auto p-4 md:p-6 lg:px-1 lg:pb-2 lg:pt-5">
          {children}
        </main>
      </div>
      {/* Orden intencional: primero la clave propia, después el segundo factor. */}
      <CambiarPasswordGate />
      <Activar2faGate />
    </div>
  );
}
