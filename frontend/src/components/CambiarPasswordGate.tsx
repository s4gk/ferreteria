"use client";

import { useState } from "react";
import { Icon } from "@/components/Icon";
import { useAuth } from "@/context/AuthProvider";
import { apiCambiarPassword, getTokenFromCookie } from "@/lib/auth";

const FIELD =
  "w-full rounded-lg border border-border-default bg-canvas px-3 py-2.5 text-[14px] text-text-primary outline-none focus:border-border-focus";
const LABEL = "mb-1.5 block text-[13px] font-semibold text-text-secondary";

/**
 * Barrera de clave provisional.
 *
 * Cuando administración (o el instalador) crea una cuenta, la contraseña la
 * conoce quien la creó. Hasta que el dueño de la cuenta la cambie, todo lo que
 * haga sería atribuible a otra persona — y eso rompe la auditoría. Por eso este
 * modal **no se puede cerrar**: es la única acción disponible al entrar.
 */
export function CambiarPasswordGate() {
  const { user, refresh } = useAuth();
  const [actual, setActual] = useState("");
  const [nueva, setNueva] = useState("");
  const [repetir, setRepetir] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  if (!user?.mustChangePassword) return null;

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (nueva !== repetir) {
      setError("Las dos contraseñas nuevas no coinciden.");
      return;
    }
    setGuardando(true);
    try {
      await apiCambiarPassword(getTokenFromCookie() ?? "", actual, nueva);
      await refresh(); // vuelve a leer /auth/me: el flag ya viene limpio
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo cambiar la contraseña.");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-border-subtle bg-surface p-6 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning-text">
            <Icon name="key-round" size={19} />
          </span>
          <div>
            <h2 className="text-[16px] font-bold text-text-primary">Cambia tu contraseña</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-text-secondary">
              Tu clave actual es provisional y la conoce quien creó la cuenta. Elige una nueva
              para que solo tú puedas entrar con este usuario.
            </p>
          </div>
        </div>

        <form onSubmit={enviar} className="mt-5 space-y-3">
          <div>
            <label className={LABEL}>Contraseña actual</label>
            <input
              className={FIELD}
              type="password"
              autoComplete="current-password"
              value={actual}
              onChange={(e) => setActual(e.target.value)}
              required
            />
          </div>
          <div>
            <label className={LABEL}>Nueva contraseña</label>
            <input
              className={FIELD}
              type="password"
              autoComplete="new-password"
              value={nueva}
              onChange={(e) => setNueva(e.target.value)}
              required
              minLength={10}
            />
            <p className="mt-1 text-[12px] text-text-tertiary">
              Mínimo 10 caracteres, con letras y números.
            </p>
          </div>
          <div>
            <label className={LABEL}>Repite la nueva contraseña</label>
            <input
              className={FIELD}
              type="password"
              autoComplete="new-password"
              value={repetir}
              onChange={(e) => setRepetir(e.target.value)}
              required
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2.5 text-[12.5px] text-error-text">
              <Icon name="alert-triangle" size={15} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={guardando}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
          >
            {guardando && <Icon name="loader" size={15} className="animate-spin" />}
            Guardar y continuar
          </button>
        </form>
      </div>
    </div>
  );
}
