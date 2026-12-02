// Supabase client for one-shot scripts.
//
// Separate from src/lib/supabase.ts because that module imports `server-only`,
// which is a Next.js build-time guard and throws outside the framework. The
// configuration must stay in step with it — notably the ws transport, without
// which createClient throws outright on Node < 22.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import ws from "ws";

export function adminClient(): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set. " +
        "Run scripts with: npx tsx --env-file=.env.local scripts/<name>.ts"
    );
  }

  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    // supabase-js constructs a Realtime client eagerly; Node < 22 has no global
    // WebSocket, so without this createClient throws before any query runs.
    realtime: { transport: ws as unknown as never },
  });
}
