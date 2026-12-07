import { NextResponse, type NextRequest } from "next/server";
import { authSiteOrigin, emailProof, HANDOFF_COOKIE, HANDOFF_PATH, handoffCookieOptions, parseHandoff, SIGNUP_PATH, SIGNUP_PROOF_COOKIE, signupCookieOptions } from "@/features/auth/password-flow";
import { independentAccounts } from "@/lib/server/auth-session";

export function GET(request: NextRequest) {
  const origin = authSiteOrigin();
  if (!origin) return new Response(null, { status: 404 });
  const site = new URL(origin);
  // Next normalizes loopback addresses to localhost in nextUrl. Check the actual Host.
  if (request.headers.get("host") !== site.host || request.nextUrl.protocol !== site.protocol) {
    return new Response(null, { status: 404 });
  }
  const query = request.nextUrl.searchParams;
  const proof = `${query.get("type") ?? ""}:${query.get("token_hash") ?? ""}`;
  const exactQuery = query.getAll("type").length === 1 && query.getAll("token_hash").length === 1 &&
    [...query.keys()].every(key => key === "type" || key === "token_hash");
  if (query.get("type") === "signup" && independentAccounts()) {
    const token = query.get("token_hash") ?? "";
    const valid = exactQuery && emailProof.test(token);
    const response = NextResponse.redirect(new URL(valid ? SIGNUP_PATH : `${SIGNUP_PATH}?invalid=1`, origin), 303);
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.cookies.set(SIGNUP_PROOF_COOKIE, valid ? token : "", signupCookieOptions(origin, valid ? 300 : 0));
    return response;
  }
  const valid = exactQuery && parseHandoff(proof);
  const response = NextResponse.redirect(new URL(valid ? HANDOFF_PATH : `${HANDOFF_PATH}?invalid=1`, origin), 303);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set(HANDOFF_COOKIE, valid ? proof : "", handoffCookieOptions(origin, valid ? 300 : 0));
  return response;
}
