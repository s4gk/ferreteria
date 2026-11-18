"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/components/Icon";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useAuth } from "@/context/AuthProvider";

const DEMO_ACCOUNTS = [
  {
    label: "Administrador",
    email: "admin@ferreteria.local",
    password: "admin1234",
    icon: "shield-check",
    hint: "Acceso total",
  },
];

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { login } = useAuth();
  const next = params.get("next") || "/";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [codigo, setCodigo] = useState("");
  const [needs2fa, setNeeds2fa] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await login(email, password, needs2fa ? codigo : undefined);
      router.replace(next);
      router.refresh();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "2FA_REQUERIDO") {
        setNeeds2fa(true);
        // No mostramos error la primera vez (solo pedimos el código).
        setError(codigo ? (err as Error).message : "");
      } else {
        setError((err as Error).message);
      }
      setLoading(false);
    }
  }

  function quickFill(account: (typeof DEMO_ACCOUNTS)[number]) {
    setEmail(account.email);
    setPassword(account.password);
    setError("");
  }

  return (
    <div className="flex min-h-screen">
      {/* Panel de marca (izquierda): ilustración + texto sobre degradado oscuro */}
      <aside className="relative hidden w-[48%] flex-col justify-between overflow-hidden p-12 text-white lg:flex">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/login-hero.jpg"
          alt=""
          aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#061a3d]/95 via-[#0a3a8a]/45 to-[#061a3d]/70" />

        <div className="relative flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/15 text-white shadow-lg ring-1 ring-white/30 backdrop-blur">
            <Icon name="wrench" size={24} />
          </span>
          <div className="flex flex-col leading-tight">
            <span className="text-[22px] font-bold tracking-tight">Ferretería ERP</span>
            <span className="text-[12px] font-medium text-white/70">Gestión interna · Multi-bodega Colombia</span>
          </div>
        </div>

        <div className="relative max-w-md">
          <h2 className="text-[32px] font-bold leading-tight">
            Toda la ferretería en un solo lugar.
          </h2>
          <p className="mt-3 text-[14px] leading-relaxed text-white/80">
            Inventario multi-bodega, punto de venta ágil, cartera, compras y facturación
            electrónica DIAN. Cada usuario ve exactamente lo que le corresponde.
          </p>
          <ul className="mt-7 flex flex-col gap-2.5">
            {[
              { icon: "boxes", text: "Kardex inmutable y costo promedio ponderado" },
              { icon: "shopping-cart", text: "POS con búsqueda instantánea y pagos múltiples" },
              { icon: "file-spreadsheet", text: "Facturación electrónica DIAN (UBL 2.1 / CUFE)" },
            ].map((f) => (
              <li
                key={f.text}
                className="flex items-center gap-3 rounded-xl bg-white/10 px-3 py-2 text-[13.5px] ring-1 ring-white/15 backdrop-blur-md"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/20">
                  <Icon name={f.icon} size={15} className="text-white" />
                </span>
                {f.text}
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-[12px] text-white/60">
          © 2026 Ferretería ERP · Todos los derechos reservados
        </p>
      </aside>

      {/* Formulario (derecha) */}
      <main className="login-bg relative flex flex-1 flex-col items-center justify-center p-6">
        <div className="absolute right-5 top-5">
          <ThemeToggle />
        </div>

        <div className="w-full max-w-sm rounded-2xl border border-border-subtle bg-surface-solid p-7 shadow-xl backdrop-blur-2xl backdrop-saturate-150 sm:p-9">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-white">
              <Icon name="wrench" size={18} />
            </span>
            <span className="text-[18px] font-bold tracking-tight text-text-primary">Ferretería ERP</span>
          </div>

          <h1 className="text-[22px] font-bold text-text-primary">Inicia sesión</h1>
          <p className="mt-1 text-[14px] text-text-tertiary">
            Ingresa tus credenciales para acceder a tu espacio de trabajo.
          </p>

          <form onSubmit={submit} className="mt-7 flex flex-col gap-4">
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-text-secondary">
                Correo electrónico
              </label>
              <div className="relative">
                <Icon
                  name="user"
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
                />
                <input
                  type="email"
                  required
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="tu@empresa.com"
                  className="w-full rounded-lg border border-border-default bg-surface px-3 py-2.5 pl-9 text-[14px] text-text-primary outline-none transition-colors placeholder:text-text-tertiary focus:border-border-focus"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-text-secondary">
                Contraseña
              </label>
              <div className="relative">
                <Icon
                  name="lock"
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
                />
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-border-default bg-surface px-3 py-2.5 pl-9 pr-10 text-[14px] text-text-primary outline-none transition-colors placeholder:text-text-tertiary focus:border-border-focus"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary transition-colors hover:text-text-secondary"
                  aria-label={showPassword ? "Ocultar contraseña" : "Mostrar contraseña"}
                >
                  <Icon name={showPassword ? "eye-off" : "eye"} size={16} />
                </button>
              </div>
            </div>

            {needs2fa && (
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-text-secondary">
                  Código de verificación (2FA)
                </label>
                <div className="relative">
                  <Icon
                    name="shield-check"
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
                  />
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    autoFocus
                    value={codigo}
                    onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
                    placeholder="123456"
                    className="w-full rounded-lg border border-border-default bg-surface px-3 py-2.5 pl-9 text-[15px] tracking-[0.3em] text-text-primary outline-none transition-colors placeholder:tracking-normal placeholder:text-text-tertiary focus:border-border-focus"
                  />
                </div>
                <p className="mt-1.5 text-[12px] text-text-tertiary">
                  Abre tu app de autenticación (Google Authenticator, Authy…) e ingresa el código de 6 dígitos.
                </p>
              </div>
            )}

            {error && (
              <div className="flex items-center gap-2 rounded-lg border border-error/30 bg-error-soft px-3 py-2 text-[13px] text-error-text">
                <Icon name="alert-circle" size={15} className="shrink-0" />
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="mt-1 flex w-full items-center justify-center gap-2 rounded-lg bg-brand px-4 py-2.5 text-[14px] font-semibold text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loading ? (
                <>
                  <Icon name="loader" size={15} className="animate-spin" />
                  Ingresando…
                </>
              ) : (
                <>
                  Iniciar sesión
                  <Icon name="arrow-right" size={15} />
                </>
              )}
            </button>
          </form>

          {/* acceso rápido demo */}
          <div className="mt-8">
            <div className="mb-3 flex items-center gap-3">
              <span className="h-px flex-1 bg-border-subtle" />
              <span className="text-[12px] font-medium text-text-tertiary">
                Cuenta de demostración
              </span>
              <span className="h-px flex-1 bg-border-subtle" />
            </div>
            <div className="grid grid-cols-1 gap-2">
              {DEMO_ACCOUNTS.map((a) => (
                <button
                  key={a.email}
                  type="button"
                  onClick={() => quickFill(a)}
                  className="group flex items-center gap-2.5 rounded-lg border border-border-subtle bg-surface px-3 py-2 text-left transition-colors hover:border-border-default hover:bg-surface-2"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-2 group-hover:bg-surface">
                    <Icon name={a.icon} size={14} className="text-brand" />
                  </span>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <span className="truncate text-[13px] font-semibold text-text-primary">
                      {a.label} <span className="font-normal text-text-tertiary">· {a.hint}</span>
                    </span>
                    <span className="truncate text-[12px] text-text-secondary">{a.email}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-canvas" />}>
      <LoginForm />
    </Suspense>
  );
}
