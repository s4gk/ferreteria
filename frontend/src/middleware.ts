import { NextResponse, type NextRequest } from "next/server";

/**
 * Edge auth gate. Cryptographically verifies the `nexus_token` cookie (same
 * HMAC-SHA256 scheme the NestJS backend signs with) and redirects:
 *   - unauthenticated → /login?next=<path>
 *   - authenticated hitting /login → the `next` param or /
 *
 * This is a UX/routing gate only — the backend guards are the real security
 * boundary and re-verify every API call against fresh DB permissions.
 */

const TOKEN_COOKIE = "ferreteria_token";
const SECRET = process.env.AUTH_SECRET ?? "review-access-secret";

// Paths reachable without a session (besides Next internals, handled by matcher).
const PUBLIC_PATHS = ["/login"];

function base64urlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  const bin = atob(b64 + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Returns true if the token's signature is valid and it has not expired. */
async function verifyToken(token: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [header, payload, signature] = parts;

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sigBuf = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    const expected = bytesToBase64url(new Uint8Array(sigBuf));
    if (expected !== signature) return false;

    const decoded = JSON.parse(
      new TextDecoder().decode(base64urlToBytes(payload)),
    ) as { exp?: number };
    if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) return false;
    return true;
  } catch {
    return false;
  }
}

export async function middleware(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const token = req.cookies.get(TOKEN_COOKIE)?.value;
  const valid = token ? await verifyToken(token) : false;
  const isPublic = PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );

  // Authenticated user on the login page → send them into the app.
  if (valid && isPublic) {
    const next = req.nextUrl.searchParams.get("next") || "/";
    return NextResponse.redirect(new URL(next, req.url));
  }

  // Unauthenticated user on a protected page → send them to login.
  if (!valid && !isPublic) {
    const url = new URL("/login", req.url);
    url.searchParams.set("next", pathname + search);
    const res = NextResponse.redirect(url);
    if (token) res.cookies.delete(TOKEN_COOKIE); // clear stale/expired token
    return res;
  }

  return NextResponse.next();
}

export const config = {
  // Corre en todo salvo internals de Next, assets estáticos y `/api/*` (esas
  // rutas son el proxy al backend NestJS, que ya las protege con sus guards;
  // si el middleware las tocara, redirigiría el login mismo a /login).
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
