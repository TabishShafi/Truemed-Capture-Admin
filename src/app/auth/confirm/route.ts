import { NextResponse, type NextRequest } from "next/server";
import { collectingSessionClient } from "@/lib/auth";
import { safeNextPath } from "@/lib/safeNext";
import type { EmailOtpType } from "@supabase/supabase-js";
import { appUrl } from "@/lib/appUrl";

/** The two flows this route is ever asked to complete. */
const ALLOWED_TYPES: readonly EmailOtpType[] = ["invite", "recovery"];

/**
 * Where every emailed link lands — invitations and password resets both.
 *
 * `@supabase/ssr`'s createServerClient hardcodes `flowType: "pkce"`
 * (node_modules/@supabase/ssr/dist/module/createServerClient.js), which stores
 * a code verifier in the browser that REQUESTED the email. That breaks the
 * moment the link is opened somewhere else — request a reset at a workstation,
 * open the mail on a phone, and exchanging a PKCE `?code=` fails with "code
 * verifier should be non-empty". Invites can't use PKCE at all: nobody
 * "requested" an invite from a browser that could hold the verifier.
 *
 * verifyOtp({ token_hash, type }) has no such requirement — the single-use
 * hash in the query string is the whole credential — so this one route serves
 * both flows and works from any device.
 *
 * Nothing here reaches client JavaScript. With Supabase's default email
 * template the session would arrive in the URL FRAGMENT, which the server
 * never sees; the email templates are changed (supabase/AUTH-SETUP.md and
 * supabase/templates/) to link here with `token_hash` in the query string
 * instead, which the server DOES see and can exchange itself.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const next = safeNextPath(url.searchParams.get("next"));

  // APP_URL, not url.origin: behind the load balancer the request arrives on
  // the container's internal hostname, which the browser cannot reach.
  const origin = appUrl();
  const fail = (reason: string) => NextResponse.redirect(new URL(`/login?error=${reason}`, origin));

  if (!tokenHash || !type || !ALLOWED_TYPES.includes(type)) return fail("bad_link");

  // Collects cookies rather than writing them through next/headers: this
  // handler returns a redirect, and the cookies verifyOtp sets have to ride on
  // THAT specific response object. Handing back a different one silently drops
  // them — the same hazard src/proxy.ts documents for its own redirects.
  const { client, jar } = collectingSessionClient(request);
  const { error } = await client.auth.verifyOtp({ token_hash: tokenHash, type });

  if (error) {
    // Never logged with the token itself. One message regardless of whether the
    // link was merely expired or was tampered with — the two should look the
    // same to whoever is holding it.
    console.warn(`[auth] ${type} link rejected: ${error.message}`);
    return fail("link_expired");
  }

  const response = NextResponse.redirect(new URL(next, origin));
  for (const cookie of jar) response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}
