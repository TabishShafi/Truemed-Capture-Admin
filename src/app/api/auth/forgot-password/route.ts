import { withAudit } from "@/lib/withAudit";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import ws from "ws";
import { appUrl } from "@/lib/appUrl";
import { clientIp, recordAccess } from "@/lib/accessLog";
import { throttleHit } from "@/lib/loginThrottle";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} — see .env.example`);
  return value;
}

/**
 * A client with NO cookies and NO PKCE. Built once, like supabase.ts's own
 * singleton, and deliberately separate from sessionClient() in lib/auth.ts.
 *
 * sessionClient() cannot be reused here: `@supabase/ssr`'s createServerClient
 * hardcodes `flowType: "pkce"`, which would store a code verifier in the
 * REQUESTING browser. The emailed link is opened somewhere else — a phone, a
 * different tab — and a PKCE `?code=` only ever exchanges successfully back
 * where it was requested. This client uses the implicit flow instead, so
 * `/auth/confirm`'s verifyOtp(token_hash) can complete the exchange from any
 * device with no verifier to carry.
 */
let mailClient: SupabaseClient | null = null;
function getMailClient(): SupabaseClient {
  if (!mailClient) {
    mailClient = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_ANON_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: "implicit" },
      // createClient builds a Realtime client eagerly, and on Node < 22 there
      // is no global WebSocket for it to use — see the identical note in
      // supabase.ts. Nothing here ever subscribes to a channel.
      realtime: { transport: ws as unknown as never },
    });
  }
  return mailClient;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Padded so a known and an unknown address take the same time to answer. */
const MIN_RESPONSE_MS = 700;

// One mail per address per minute, so an address can't be mailed on every
// keystroke. Per-address alone lets one caller mail the whole company
// directory once a minute each, so a per-IP hourly cap and a system-wide one
// bound the total. Counted in Postgres (lib/loginThrottle.ts) so the caps
// hold across restarts and instances.
const HOUR_S = 60 * 60;
const PER_IP_PER_HOUR = 10;
const GLOBAL_PER_HOUR = 30;

async function throttled(email: string, ip: string | null): Promise<boolean> {
  return (
    (await throttleHit(`reset:email:${email}`, 1, 60, 60)) ||
    (await throttleHit(`reset:ip:${ip ?? "?"}`, PER_IP_PER_HOUR, HOUR_S, HOUR_S)) ||
    (await throttleHit("reset:global", GLOBAL_PER_HOUR, HOUR_S, HOUR_S))
  );
}

/**
 * Requests a password-reset email. ALWAYS answers the same way, in the same
 * rough time, whether or not the address has an account — matching the
 * deliberately vague behaviour of /api/auth/signin. The alternative (saying
 * "no account with that email") turns this into an account-existence oracle
 * for every email address in the company directory.
 */
async function POST_handler(request: Request) {
  const startedAt = Date.now();
  const body = (await request.json().catch(() => ({}))) as { email?: string };
  const email = (body.email ?? "").trim().toLowerCase().slice(0, 320);

  const settle = async () => {
    const elapsed = Date.now() - startedAt;
    if (elapsed < MIN_RESPONSE_MS) await new Promise((r) => setTimeout(r, MIN_RESPONSE_MS - elapsed));
    return Response.json({ ok: true });
  };

  if (!EMAIL_RE.test(email) || (await throttled(email, clientIp(request.headers)))) return settle();

  const { error } = await getMailClient().auth.resetPasswordForEmail(email, {
    redirectTo: `${appUrl()}/auth/confirm?type=recovery&next=/reset-password`,
  });
  // Supabase already answers success for an unknown address. This only catches
  // the OTHER failures — SMTP down, a project rate limit — which the caller
  // must still not be able to tell apart from success.
  if (error) console.warn(`[auth] password reset request failed for ${email}: ${error.message}`);

  // No session exists for this request — recorded with a null actor id,
  // matched to the target by email alone.
  recordAccess({ id: null, email: "(unauthenticated)" }, "password_reset_request", { targetEmail: email });

  return settle();
}

export const POST = withAudit("/api/auth/forgot-password", POST_handler);
