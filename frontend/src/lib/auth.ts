/**
 * Helpers de autenticación del cliente (adaptados al backend NestJS de ferretería).
 *
 * Contrato del backend:
 *   POST /api/auth/login  {email,password} -> { accessToken, refreshToken }
 *   POST /api/auth/me     (Bearer)          -> { id, email, roles[], permisos[] }
 * El access token es un JWT HS256 firmado con JWT_SECRET. Lo guardamos en una
 * cookie no-httpOnly (`ferreteria_token`) para que el middleware (edge) y los
 * componentes cliente puedan leerlo. La cookie NO es la frontera de seguridad:
 * cada llamada protegida la verifican los guards de NestJS contra la BD.
 */

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "/api";

export const TOKEN_COOKIE = "ferreteria_token";
export const REFRESH_COOKIE = "ferreteria_refresh";
// El access token dura ~1h (JWT_ACCESS_TTL); la cookie vive lo del refresh
// porque el refresh silencioso renueva el access sin re-login.
const TOKEN_MAX_AGE = 60 * 60 * 24 * 30; // 30d (alineado al refresh token)

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  roles: string[];
  permissions: string[];
  /** Clave provisional: hay que cambiarla antes de poder operar. */
  mustChangePassword: boolean;
  /** Segundo factor activo en esta cuenta. */
  twoFactor: boolean;
  /** La política exige 2FA a esta cuenta y todavía no lo tiene. */
  mustEnable2fa: boolean;
};

/** Claves de permisos — espejo del catálogo del backend (RBAC). */
export const PERM = {
  USERS_MANAGE: "usuarios.administrar",
  INV_READ: "inventario.leer",
  INV_COST_READ: "inventario.costo.leer",
  POS_SELL: "pos.vender",
  CARTERA_MANAGE: "cartera.gestionar",
  CASH_OPERATE: "cajas.operar",
  VENTAS_ANULAR: "ventas.anular",
  CONFIG_MANAGE: "config.administrar",
} as const;

/**
 * ¿`user` satisface `required`? El rol ADMIN pasa todo (superusuario). Con
 * varios permisos requeridos basta cumplir cualquiera (los gates del nav
 * expresan "puedes ver esto si tienes alguno de estos").
 */
export function can(
  user: Pick<AuthUser, "permissions" | "roles"> | null | undefined,
  required?: string | string[],
): boolean {
  if (!user) return false;
  if ((user.roles ?? []).includes("ADMIN")) return true;
  if (!required) return true;
  const list = Array.isArray(required) ? required : [required];
  if (list.length === 0) return true;
  const granted = user.permissions ?? [];
  return list.some((p) => granted.includes(p));
}

/** Superadmin global (rol ADMIN). */
export function isSuperadmin(
  user: Pick<AuthUser, "roles"> | null | undefined,
): boolean {
  return !!user && (user.roles ?? []).includes("ADMIN");
}

// ---- cookie del token (cliente) -------------------------------------------

export function getTokenFromCookie(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${TOKEN_COOKIE}=([^;]*)`),
  );
  return match ? decodeURIComponent(match[1]) : null;
}

export function setTokenCookie(token: string) {
  document.cookie = `${TOKEN_COOKIE}=${token}; path=/; max-age=${TOKEN_MAX_AGE}; samesite=lax`;
}

export function clearTokenCookie() {
  document.cookie = `${TOKEN_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

// ---- refresh token (cliente) ----------------------------------------------

export function getRefreshFromCookie(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(
    new RegExp(`(?:^|; )${REFRESH_COOKIE}=([^;]*)`),
  );
  return match ? decodeURIComponent(match[1]) : null;
}

export function setRefreshCookie(token: string) {
  document.cookie = `${REFRESH_COOKIE}=${token}; path=/; max-age=${TOKEN_MAX_AGE}; samesite=lax`;
}

export function clearRefreshCookie() {
  document.cookie = `${REFRESH_COOKIE}=; path=/; max-age=0; samesite=lax`;
}

/** Segundos hasta que expire el access token (o 0 si no se puede leer). */
export function secondsUntilExpiry(token: string): number {
  try {
    const payload = token.split(".")[1];
    if (!payload) return 0;
    const json = JSON.parse(
      decodeURIComponent(
        atob(payload.replace(/-/g, "+").replace(/_/g, "/"))
          .split("")
          .map((c) => `%${("00" + c.charCodeAt(0).toString(16)).slice(-2)}`)
          .join(""),
      ),
    ) as { exp?: number };
    if (!payload || !json.exp) return 0;
    return json.exp - Math.floor(Date.now() / 1000);
  } catch {
    return 0;
  }
}

/**
 * Fallo al rotar el par de tokens. Distingue los dos casos porque la reacción
 * es opuesta: si el servidor RECHAZA el refresh la sesión está muerta y hay que
 * mandar al login; si lo que falló fue la red (túnel caído, wifi que parpadea)
 * la sesión sigue viva y borrar las cookies desloguearía a alguien que no tenía
 * por qué perder su turno de caja a medias.
 */
export class RefreshError extends Error {
  readonly sesionTerminada: boolean;
  constructor(sesionTerminada: boolean) {
    super(sesionTerminada ? "refresh-rechazado" : "refresh-sin-red");
    this.sesionTerminada = sesionTerminada;
  }
}

/** Rota el par de tokens con el refresh token guardado. */
export async function apiRefresh(
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken: string }> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    throw new RefreshError(false);
  }
  // El backend rota y revoca: un 401 aquí es refresh vencido, ya usado por otra
  // pestaña, o revocado. Un 5xx es el servidor, no la sesión.
  if (!res.ok) throw new RefreshError(res.status === 401 || res.status === 403);
  return (await res.json()) as { accessToken: string; refreshToken: string };
}

// ---- llamadas al API -------------------------------------------------------

/** Nombre legible derivado del correo (el backend /me no entrega nombre). */
function nameFromEmail(email: string): string {
  const local = (email.split("@")[0] || "Usuario").replace(/[._-]+/g, " ");
  return local
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Inicia sesión y resuelve el usuario completo (login + /me). */
/** Error de login que distingue el reto de segundo factor (2FA). */
export class LoginError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

export async function apiLogin(
  email: string,
  password: string,
  codigo?: string,
): Promise<{ token: string; refreshToken: string; user: AuthUser }> {
  const res = await fetch(`${API_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, ...(codigo ? { codigo } : {}) }),
  });
  if (!res.ok) {
    let message = "No fue posible iniciar sesión.";
    let code: string | undefined;
    try {
      const body = await res.json();
      code = body?.code;
      if (code === "2FA_REQUERIDO") {
        message = codigo ? "Código de verificación inválido." : "Ingresa el código de tu app de autenticación.";
      } else if (res.status === 401) message = "Credenciales inválidas.";
      else if (body?.message) message = String(body.message);
    } catch {
      /* keep default */
    }
    throw new LoginError(message, code);
  }
  const { accessToken, refreshToken } = (await res.json()) as {
    accessToken: string;
    refreshToken: string;
  };
  const user = await fetchMe(accessToken);
  return { token: accessToken, refreshToken, user };
}

// ---- 2FA (self-service) ----------------------------------------------------

export type Estado2fa = { activo: boolean };
export type Setup2fa = { secret: string; otpauth: string };

/** Usuario actual (permisos frescos) con el token de la cookie. */
export async function fetchMe(token: string): Promise<AuthUser> {
  const res = await fetch(`${API_URL}/auth/me`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error("session-invalid");
  const u = (await res.json()) as {
    id?: string;
    sub?: string;
    email: string;
    nombre?: string;
    roles?: string[];
    permisos?: string[];
    permissions?: string[];
    debeCambiarPassword?: boolean;
    twoFactorActivo?: boolean;
    debeActivar2fa?: boolean;
  };
  return {
    id: u.id ?? u.sub ?? "",
    email: u.email,
    name: nameFromEmail(u.email),
    roles: u.roles ?? [],
    permissions: u.permisos ?? u.permissions ?? [],
    mustChangePassword: u.debeCambiarPassword ?? false,
    twoFactor: u.twoFactorActivo ?? false,
    mustEnable2fa: u.debeActivar2fa ?? false,
  };
}

/** Iniciales para el avatar, p.ej. "Administrador General" → "AG". */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Cambio de contraseña por el propio usuario. Es la única salida del estado
 * "clave provisional": el backend limpia el flag al aceptarla.
 */
export async function apiCambiarPassword(
  token: string,
  actual: string,
  nueva: string,
): Promise<void> {
  const res = await fetch(`${API_URL}/auth/cambiar-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ actual, nueva }),
  });
  if (!res.ok) {
    let message = "No se pudo cambiar la contraseña.";
    try {
      const body = await res.json();
      if (body?.message) message = Array.isArray(body.message) ? body.message[0] : String(body.message);
    } catch {
      /* keep default */
    }
    throw new Error(message);
  }
}
