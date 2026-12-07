import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { AUTH_COOKIE_NAME, accountAccess, authCookieOptions, demoMode, getAuthConfig, isAuthCookie } from "@/lib/server/auth-session";
import type { Database } from "@/types/database";

function privateResponse(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Pragma", "no-cache");
  response.headers.set("Expires", "0");
  response.headers.set("CDN-Cache-Control", "private, no-store");
  response.headers.set("Vercel-CDN-Cache-Control", "private, no-store");
  return response;
}

function redirectToLogin(request: NextRequest, response: NextResponse) {
  const redirect = request.nextUrl.pathname.startsWith("/api/")
    ? NextResponse.json({ message: "请先登录。" }, { status: 401 })
    : NextResponse.redirect(new URL("/login", request.url));
  response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  for (const header of ["cache-control", "expires", "pragma"]) {
    const value = response.headers.get(header);
    if (value) redirect.headers.set(header, value);
  }
  return privateResponse(redirect);
}

export async function proxy(request: NextRequest) {
  if (demoMode(process.env)) return privateResponse(NextResponse.next({ request }));
  const auth = getAuthConfig();
  const isLoginPage = request.nextUrl.pathname === "/login";
  if (["/auth/confirm", "/auth/set-password", "/auth/recovery", "/auth/signup"].includes(request.nextUrl.pathname)) {
    const response = privateResponse(NextResponse.next({ request }));
    response.headers.set("Referrer-Policy", request.nextUrl.pathname === "/auth/confirm" ? "no-referrer" : "same-origin");
    return response;
  }
  if (!auth) {
    const response = NextResponse.next({ request });
    return isLoginPage ? privateResponse(response) : redirectToLogin(request, response);
  }
  let response = NextResponse.next({ request });
  const { url, publishableKey } = auth;
  const client = createServerClient<Database>(url, publishableKey, {
    cookieOptions: { name: AUTH_COOKIE_NAME, ...authCookieOptions(url) },
    cookies: {
      getAll() { return request.cookies.getAll(); },
      setAll(toSet, headers) {
        toSet.forEach(({ name, value }) => request.cookies.set(name, value));
        const previous = response.cookies.getAll();
        response = NextResponse.next({ request });
        previous.forEach(cookie => response.cookies.set(cookie));
        toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, authCookieOptions(url, options)));
        Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value));
      },
    },
  });
  let access: Awaited<ReturnType<typeof accountAccess>> = "unavailable";
  try {
    const { data, error } = await client.auth.getUser();
    if (!error && data.user) access = await accountAccess(client, data.user.id);
  } catch {
    // Auth outages fail closed for private routes below.
  }
  if (access === "denied") {
    try {
      await client.auth.signOut({ scope: "local" });
    } catch {
      // The local session is discarded even when Auth revocation is unavailable.
    }
    for (const { name } of request.cookies.getAll()) {
      if (isAuthCookie(name)) response.cookies.set(name, "", authCookieOptions(url, { maxAge: 0 }));
    }
  }
  if (access !== "allowed" && !isLoginPage) return redirectToLogin(request, response);
  return privateResponse(response);
}

export const config = { matcher: ["/", "/profile", "/records", "/sleep", "/pairing", "/login", "/auth/:path*", "/api/health/:path*"] };
