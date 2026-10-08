"use client";

import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { useAuth } from "@/context/AuthProvider";

const FIELD =
  "w-full rounded-lg border border-border-default bg-canvas px-3 py-2.5 text-[13px] text-text-primary outline-none focus:border-border-focus";

/**
 * Alta obligatoria del segundo factor para cuentas administrativas.
 *
 * Cuando la política `EXIGIR_2FA_ADMIN` está encendida, el backend responde 403
 * a todo lo que no sea `/auth/*`. Este modal es el camino de salida: monta el
 * TOTP y desbloquea la cuenta. Igual que la barrera de contraseña, no se cierra.
 */
export function Activar2faGate() {
  const { user, refresh, authFetch } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [codigo, setCodigo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  // Si además arrastra una clave provisional, primero se cambia esa: montar un
  // segundo factor sobre una contraseña que conoce otra persona no protege nada.
  const activo = !!user?.mustEnable2fa && !user?.mustChangePassword;

  const iniciar = useCallback(async () => {
    setError(null);
    try {
      const res = await authFetch("/auth/2fa/setup", { method: "POST" });
      if (!res.ok) throw new Error();
      setSetup((await res.json()) as { secret: string; otpauth: string });
    } catch {
      setError("No se pudo generar el código. Intenta de nuevo.");
    }
  }, [authFetch]);

  useEffect(() => {
    if (activo && !setup) void iniciar();
  }, [activo, setup, iniciar]);

  if (!activo) return null;

  async function confirmar(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setCargando(true);
    try {
      const res = await authFetch("/auth/2fa/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codigo }),
      });
      if (!res.ok) throw new Error();
      await refresh(); // /auth/me ya no pedirá activarlo
    } catch {
      setError("El código no es válido. Revisa que la hora del teléfono esté correcta.");
      setCodigo("");
    } finally {
      setCargando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-border-subtle bg-surface p-6 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
            <Icon name="shield-check" size={19} />
          </span>
          <div>
            <h2 className="text-[16px] font-bold text-text-primary">Activa la verificación en dos pasos</h2>
            <p className="mt-1 text-[12.5px] leading-relaxed text-text-secondary">
              Esta cuenta puede anular facturas, cambiar precios y ver toda la auditoría. Antes de
              operar, protégela con un segundo factor.
            </p>
          </div>
        </div>

        {!setup ? (
          <p className="mt-6 flex items-center gap-2 text-[13px] text-text-secondary">
            <Icon name="loader" size={15} className="animate-spin" /> Generando tu clave…
          </p>
        ) : (
          <>
            <div className="mt-5 flex flex-col items-center gap-3 rounded-xl border border-border-subtle bg-canvas p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(setup.otpauth)}`}
                alt="Código QR para la app de autenticación"
                width={180}
                height={180}
                className="rounded-lg bg-white p-2"
              />
              <p className="text-center text-[12px] text-text-secondary">
                Escanéalo con Google Authenticator, Authy o similar.
              </p>
              <div className="w-full text-center">
                <p className="text-[11px] text-text-tertiary">O escribe esta clave a mano:</p>
                <code className="mt-1 block break-all rounded-lg bg-surface px-2 py-1.5 text-[12px] font-semibold tracking-wider text-text-primary">
                  {setup.secret}
                </code>
              </div>
            </div>

            <form onSubmit={confirmar} className="mt-4 space-y-3">
              <input
                className={`${FIELD} text-center text-[18px] tracking-[0.4em]`}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="000000"
                value={codigo}
                onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
                required
              />
              {error && (
                <div className="flex items-start gap-2 rounded-lg bg-error-soft px-3 py-2.5 text-[12.5px] text-error-text">
                  <Icon name="alert-triangle" size={15} className="mt-0.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
              <button
                type="submit"
                disabled={cargando || codigo.length !== 6}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
              >
                {cargando && <Icon name="loader" size={15} className="animate-spin" />}
                Activar y continuar
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
