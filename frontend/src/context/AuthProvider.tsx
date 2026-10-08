"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  API_URL,
  apiLogin,
  apiRefresh,
  can,
  clearRefreshCookie,
  clearTokenCookie,
  fetchMe,
  getRefreshFromCookie,
  getTokenFromCookie,
  isSuperadmin,
  RefreshError,
  secondsUntilExpiry,
  setRefreshCookie,
  setTokenCookie,
  type AuthUser,
} from "@/lib/auth";

type AuthContextValue = {
  user: AuthUser | null;
  loading: boolean;
  isSuperadmin: boolean;
  /** Returns true if the user holds (any of) the required permission(s). */
  can: (required?: string | string[]) => boolean;
  login: (email: string, password: string, codigo?: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  /** fetch() that injects the Bearer token and handles 401 by logging out. */
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  initialUser = null,
}: {
  children: ReactNode;
  initialUser?: AuthUser | null;
}) {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(initialUser);
  const [loading, setLoading] = useState(!initialUser);

  // Un único refresh en vuelo compartido (evita rotaciones concurrentes que se
  // revocan entre sí cuando varios 401 + el timer disparan a la vez).
  const refreshing = useRef<Promise<string | null> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** El último refresh falló por red (no por rechazo): la sesión sigue viva. */
  const sinRed = useRef(false);

  /**
   * Cierra la sesión en el cliente y LLEVA AL LOGIN.
   *
   * El redirect no es cosmético. Antes, cuando no se podía restaurar la sesión
   * se hacía `setUser(null)` y nada más: el middleware del edge solo corre en
   * navegaciones completas, así que quien ya tenía el shell pintado se quedaba
   * dentro de la app con `user` en null. Eso es exactamente lo que se veía —
   * «Invitado», «Sin rol asignado» y ni un módulo en el menú, porque todos los
   * gates de permiso consultan `can(user, ...)` y con `user` null cierran todo.
   * Sin ningún error a la vista y sin una sola petición al API.
   */
  const terminarSesion = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    clearTokenCookie();
    clearRefreshCookie();
    setUser(null);
    setLoading(false);
    // Ya en /login no hay a dónde ir (y volver a empujar haría un bucle).
    const aqui = typeof window === "undefined" ? "/" : window.location.pathname;
    if (aqui.startsWith("/login")) return;
    router.replace(`/login?next=${encodeURIComponent(aqui)}`);
  }, [router]);

  /**
   * Rota el par de tokens con el refresh guardado. Devuelve el nuevo access
   * token, o null si el refresh no es válido (sesión terminada).
   */
  const doRefresh = useCallback(async (): Promise<string | null> => {
    if (refreshing.current) return refreshing.current;
    const rt = getRefreshFromCookie();
    if (!rt) {
      sinRed.current = false;
      return null;
    }
    refreshing.current = (async () => {
      try {
        const { accessToken, refreshToken } = await apiRefresh(rt);
        setTokenCookie(accessToken);
        setRefreshCookie(refreshToken);
        sinRed.current = false;
        scheduleRefresh(accessToken);
        return accessToken;
      } catch (e) {
        sinRed.current = e instanceof RefreshError && !e.sesionTerminada;
        if (!sinRed.current) {
          /*
            Rechazado, pero puede no ser culpa nuestra: el backend rota y revoca
            el refresh en cuanto se usa, así que con dos pestañas abiertas la que
            llega segunda presenta un token ya gastado y recibe 401. Si mientras
            tanto la otra pestaña dejó en la cookie un access token fresco, la
            sesión está perfectamente viva y cerrarla aquí sacaría al usuario de
            la app por haber abierto una pestaña de más.
          */
          const vigente = getTokenFromCookie();
          if (vigente && getRefreshFromCookie() !== rt && secondsUntilExpiry(vigente) > 60) {
            sinRed.current = false;
            scheduleRefresh(vigente);
            return vigente;
          }
        }
        return null;
      } finally {
        refreshing.current = null;
      }
    })();
    return refreshing.current;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Agenda el refresh silencioso ~60s antes de que expire el access token. */
  const scheduleRefresh = useCallback((token: string) => {
    if (timer.current) clearTimeout(timer.current);
    const secs = secondsUntilExpiry(token);
    // Refresca a falta de 60s; si ya casi expira, en 1s.
    const delay = Math.max(secs - 60, 1) * 1000;
    const intentar = () => {
      void doRefresh().then((nuevo) => {
        // Con token nuevo, `doRefresh` ya reprogramó el siguiente.
        if (nuevo) return;
        // Sin red la sesión sigue viva: se reintenta y no se echa a nadie.
        if (sinRed.current) {
          timer.current = setTimeout(intentar, 30_000);
          return;
        }
        // Refresh rechazado: sesión muerta. Antes esto se ignoraba y la
        // pantalla quedaba colgada sin usuario hasta que alguien recargara.
        terminarSesion();
      });
    };
    timer.current = setTimeout(intentar, delay);
  }, [doRefresh, terminarSesion]);

  const loadFromCookie = useCallback(async () => {
    let token = getTokenFromCookie();
    // Access expirado o ausente pero con refresh válido → renovamos en silencio.
    if (!token || secondsUntilExpiry(token) <= 0) {
      token = await doRefresh();
    }
    if (!token) {
      // Corte de red al renovar: no se borra nada ni se echa al usuario, la
      // sesión sigue siendo válida y el reintento la recupera.
      if (sinRed.current) {
        setLoading(false);
        scheduleRefresh("");
        return;
      }
      terminarSesion();
      return;
    }
    try {
      const me = await fetchMe(token);
      setUser(me);
      scheduleRefresh(token);
      setLoading(false);
    } catch {
      terminarSesion();
    }
  }, [doRefresh, scheduleRefresh, terminarSesion]);

  useEffect(() => {
    if (!initialUser) void loadFromCookie();
    else scheduleRefresh(getTokenFromCookie() ?? "");
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = useCallback(
    async (email: string, password: string, codigo?: string) => {
      const { token, refreshToken, user: u } = await apiLogin(email, password, codigo);
      setTokenCookie(token);
      setRefreshCookie(refreshToken);
      setUser(u);
      setLoading(false);
      scheduleRefresh(token);
      return u;
    },
    [scheduleRefresh],
  );

  const logout = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    const token = getTokenFromCookie();
    const refreshToken = getRefreshFromCookie();
    // Revoca el refresh token en el servidor (registra LOGOUT en auditoría).
    try {
      await fetch(`${API_URL}/auth/logout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ refreshToken: refreshToken ?? "" }),
      });
    } catch {
      /* ignore */
    }
    clearTokenCookie();
    clearRefreshCookie();
    setUser(null);
    router.replace("/login");
    router.refresh();
  }, [router]);

  const authFetch = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const url = path.startsWith("http") ? path : `${API_URL}${path}`;
      const hacer = (token: string | null) => {
        const headers = new Headers(init.headers);
        if (token) headers.set("Authorization", `Bearer ${token}`);
        /*
          JSON por defecto, pero NUNCA sobre un FormData: ahí el
          `Content-Type` lo tiene que poner el navegador, porque incluye el
          `boundary` que separa las partes. Escribirlo a mano dejaba al
          servidor sin saber dónde empieza el archivo, y la subida de fotos
          llegaba vacía con un error que no señalaba a este sitio.
        */
        const esFormulario = typeof FormData !== "undefined" && init.body instanceof FormData;
        if (init.body && !esFormulario && !headers.has("Content-Type")) {
          headers.set("Content-Type", "application/json");
        }
        return fetch(url, { ...init, headers, cache: "no-store" });
      };

      let res = await hacer(getTokenFromCookie());
      if (res.status === 401) {
        // Access token vencido/rechazado → intentamos rotar y reintentar 1 vez.
        const nuevo = await doRefresh();
        if (nuevo) {
          res = await hacer(nuevo);
        }
        if (res.status === 401) terminarSesion();
      }
      return res;
    },
    [doRefresh, terminarSesion],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      isSuperadmin: isSuperadmin(user),
      can: (required) => can(user, required),
      login,
      logout,
      refresh: loadFromCookie,
      authFetch,
    }),
    [user, loading, login, logout, loadFromCookie, authFetch],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth debe usarse dentro de <AuthProvider>");
  return ctx;
}
