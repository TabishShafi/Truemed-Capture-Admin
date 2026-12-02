// Supabase client. SERVER ONLY.
//
// The `server-only` import is the guard that matters: if any client component
// ever pulls this module in — directly or through a chain of imports — the
// build FAILS rather than shipping the service-role key to a browser. That key
// bypasses row level security entirely, so a leak is not a degraded state, it
// is total access to every patient record in the project.
//
// The anon key is deliberately unused. Every query in this app runs from a
// route handler or a server-side lib, so a browser-usable key would add an
// attack surface and buy nothing. RLS is enabled on all tables with no
// policies (see supabase/migrations/0001_init.sql), so even if the anon key
// leaked it would reach nothing.
import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Agent, fetch as undiciFetch } from "undici";
import ws from "ws";

let cached: SupabaseClient | null = null;

/**
 * Keep-alive dispatcher shared by every Supabase request from this process.
 *
 * Every round trip to the project costs ~250ms of network latency, and a TLS
 * handshake on top roughly doubles it. Node's default agent drops idle
 * connections after ~4s, so anything less frequent than the queue poll pays
 * the handshake again; this keeps sockets warm for 60s instead.
 */
// 16 sockets was sized for one reviewer. Every queue poll, page render and
// audit insert queues behind them; with a few dozen concurrent users the
// wait exceeded the round trip it was meant to save.
const keepAliveAgent = new Agent({
  keepAliveTimeout: 60_000,
  connections: Number(process.env.SUPABASE_MAX_CONNECTIONS || 64),
});

/**
 * Exported because auth.ts's sessionClient() now carries the READ path.
 *
 * That client is built fresh per request, so on Node's default agent every
 * queue poll would open a new TLS connection — reintroducing exactly the cost
 * the dispatcher above exists to avoid, on the hottest query in the app. The
 * Agent lives at module scope, so a per-request client still reuses this
 * process's warm sockets.
 */
export const keepAliveFetch: typeof fetch = (input, init) =>
  undiciFetch(input as Parameters<typeof undiciFetch>[0], {
    ...(init as Parameters<typeof undiciFetch>[1]),
    dispatcher: keepAliveAgent,
  }) as unknown as Promise<Response>;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing ${name}. Set it in .env.local — see .env.example. ` +
        `The app cannot read or write requisitions without it.`
    );
  }
  return value;
}

/**
 * The service-role client, created once per process.
 *
 * Lazy rather than module-level so importing this file doesn't throw during a
 * build that has no credentials — the error should surface on the first real
 * query, naming the missing variable, not as an opaque build failure.
 */
export function supabase(): SupabaseClient {
  if (cached) return cached;

  cached = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: {
      // No user sessions: this is a trusted server-side client, and persisting
      // or refreshing a session would be meaningless and slightly risky.
      persistSession: false,
      autoRefreshToken: false,
    },
    db: { schema: "public" },
    global: { fetch: keepAliveFetch },
    // supabase-js builds a Realtime client eagerly inside createClient, and on
    // Node < 22 there is no global WebSocket for it to use — so createClient
    // THROWS at startup even though this app never subscribes to anything.
    // Supplying the transport satisfies it; no socket is actually opened
    // unless a channel is subscribed to, which nothing here does.
    realtime: { transport: ws as unknown as never },
  });

  return cached;
}

/**
 * Turns a Supabase error into a thrown Error.
 *
 * Supabase returns { data, error } rather than rejecting, so a forgotten error
 * check reads as an empty result — a queue that silently shows nothing instead
 * of reporting that the database is unreachable. Every call site goes through
 * here so that cannot happen quietly.
 */
export function unwrap<T>(result: { data: T | null; error: { message: string } | null }, context: string): T {
  if (result.error) throw new Error(`${context}: ${result.error.message}`);
  if (result.data === null) throw new Error(`${context}: no data returned`);
  return result.data;
}
