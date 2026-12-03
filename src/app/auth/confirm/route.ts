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
 * both flows and works from any device. The email templates
 * (supabase/templates/, supabase/AUTH-SETUP.md) link here with `token_hash` in
 * the query string.
 *
 * GET only shows a "Continue" button; the hash is spent on its POST. Outlook
 * Safe Links and other mail scanners open every link in an incoming email, and
 * when GET spent the hash the scanner used the invite before the person ever
 * clicked ("link expired" on every Microsoft 365 mailbox, Gmail fine).
 * Scanners follow links; they do not submit forms.
 */

function params(source: URLSearchParams | FormData) {
  const tokenHash = source.get("token_hash");
  const type = source.get("type") as EmailOtpType | null;
  const next = safeNextPath(typeof source.get("next") === "string" ? (source.get("next") as string) : null);
  const ok = typeof tokenHash === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(tokenHash) && !!type && ALLOWED_TYPES.includes(type);
  return ok ? { tokenHash: tokenHash as string, type: type as EmailOtpType, next } : null;
}

// APP_URL, not the request's origin: behind the load balancer the request
// arrives on the container's internal hostname, which the browser cannot reach.
// 303 so a POST is followed by a GET of the next page, never a re-POST.
const fail = (reason: string) => NextResponse.redirect(new URL(`/login?error=${reason}`, appUrl()), 303);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function GET(request: NextRequest) {
  const p = params(new URL(request.url).searchParams);
  if (!p) return fail("bad_link");
  const invite = p.type === "invite";
  const title = invite ? "Accept your invitation" : "Reset your password";
  const lead = invite ? "Continue to set your password and finish setting up your account." : "Continue to choose a new password.";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · TrueMed Capture Admin</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#0F172A;padding:16px;box-sizing:border-box}
.card{background:#fff;border:1px solid #E2E8F0;border-top:4px solid #0284C7;border-radius:12px;padding:32px;max-width:420px;width:100%;box-sizing:border-box}
.brand{font-weight:700;margin:0 0 20px}.brand span{color:#0284C7}h1{font-size:20px;margin:0 0 8px}p{color:#475569;font-size:15px;line-height:22px;margin:0 0 24px}
button{width:100%;background:#0284C7;color:#fff;border:0;border-radius:8px;padding:12px;font-size:15px;font-weight:600;cursor:pointer}button:hover{background:#0369A1}button:focus-visible{outline:2px solid #0284C7;outline-offset:2px}</style></head>
<body><main class="card"><p class="brand">TrueMed <span>Capture</span></p><h1>${title}</h1><p>${lead}</p>
<form method="post" action="/auth/confirm"><input type="hidden" name="token_hash" value="${esc(p.tokenHash)}"><input type="hidden" name="type" value="${esc(p.type)}"><input type="hidden" name="next" value="${esc(p.next)}"><button type="submit" autofocus>Continue</button></form></main></body></html>`;
  return new NextResponse(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(request: NextRequest) {
  // Only this site's own Continue page may post here. Another site auto-submitting
  // ITS OWN valid token would sign the visitor into the attacker's account (login
  // CSRF). Browsers always send Sec-Fetch-Site on a form post; CSP form-action
  // and frame-ancestors (next.config.ts) cover the page itself.
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return fail("bad_link");
  const p = params(await request.formData().catch(() => new FormData()));
  if (!p) return fail("bad_link");

  // Collects cookies rather than writing them through next/headers: this
  // handler returns a redirect, and the cookies verifyOtp sets have to ride on
  // THAT specific response object. Handing back a different one silently drops
  // them — the same hazard src/proxy.ts documents for its own redirects.
  const { client, jar } = collectingSessionClient(request);
  const { error } = await client.auth.verifyOtp({ token_hash: p.tokenHash, type: p.type });

  if (error) {
    // Never logged with the token itself. One message regardless of whether the
    // link was merely expired or was tampered with — the two should look the
    // same to whoever is holding it.
    console.warn(`[auth] ${p.type} link rejected: ${error.message}`);
    return fail("link_expired");
  }

  const response = NextResponse.redirect(new URL(p.next, appUrl()), 303);
  for (const cookie of jar) response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}
