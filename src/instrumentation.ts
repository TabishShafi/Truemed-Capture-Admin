// Process-level hooks: what runs once at startup, once a minute, and on every
// unhandled server error. See node_modules/next/dist/docs/.../instrumentation.md.
//
// Everything Node-only is imported INSIDE register(), after the runtime check:
// this file is loaded for every runtime Next builds, and a top-level import of
// the Supabase client (undici, ws) would break the edge bundle.

import type { Instrumentation } from "next";

/**
 * Set when the startup schema probe finds a migration missing. Read by
 * /api/health so the load balancer sees "degraded" instead of a server that
 * answers 200 and then 500s on the first real query.
 */
let schemaProblem: string | null = null;

export function schemaStatus(): string | null {
  return schemaProblem;
}

/**
 * The columns and helpers a deploy depends on, with the migration that adds
 * each. Same shape as scripts/check-supabase.ts, kept to the ones added since
 * the checks there were written; the script remains the full pre-flight.
 */
const REQUIRED_COLUMNS: Array<{ table: string; column: string; migration: string }> = [
  { table: "profiles", column: "mfa_enrolled", migration: "0023_mfa.sql" },
  { table: "profiles", column: "review_columns", migration: "0028_profiles_review_columns.sql" },
  { table: "requisition_queue", column: "submission_outcome", migration: "0029_queue_submission_outcome.sql" },
  { table: "requisitions", column: "processing_started_at", migration: "0033_processing_started_at.sql" },
  { table: "facilities", column: "accession_pattern", migration: "0035_facility_accession_deep.sql" },
  { table: "requisitions", column: "deep_extract", migration: "0035_facility_accession_deep.sql" },
  { table: "requisitions", column: "scanned_pages", migration: "0046_scan_pages.sql" },
  { table: "compendium_entries", column: "position", migration: "0047_compendium_position.sql" },
  { table: "requisitions", column: "files_purged_at", migration: "0049_retention.sql" },
  { table: "access_log", column: "outcome", migration: "0050_audit_revamp.sql" },
  { table: "facilities", column: "send_ce", migration: "0052_ce_order_api.sql" },
  { table: "facilities", column: "extraction_notes", migration: "0053_extraction_notes.sql" },
  { table: "user_facilities", column: "facility_id", migration: "0054_user_facilities.sql" },
  { table: "facilities", column: "split_notes", migration: "0055_split_notes.sql" },
  { table: "performing_labs", column: "api", migration: "0057_compendium_api.sql" },
  // Without this table the auth throttles are per-process (lib/loginThrottle.ts).
  { table: "auth_throttle", column: "locked_until", migration: "0059_auth_throttle.sql" },
];

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // A build (next build) also runs this; there is nothing to probe there.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  // Main-thread stall detector. A half-second timer that fires more than
  // 250ms late means the event loop was blocked that long — and so was every
  // request in flight. Logged so a slow "Loading requisition…" can be told
  // apart from a slow database: no [loop] lines beside it means the wait was
  // I/O, not this process.
  let due = Date.now() + 500;
  setInterval(() => {
    const late = Date.now() - due;
    if (late > 250) console.warn(`[loop] main thread blocked ~${late}ms`);
    due = Date.now() + 500;
  }, 500).unref();

  const { supabase } = await import("@/lib/supabase");

  // Schema probe, once. Selecting one named column is the cheapest way to ask
  // PostgREST whether it knows about it; head:true returns no rows.
  const problems: string[] = [];
  for (const { table, column, migration } of REQUIRED_COLUMNS) {
    const { error } = await supabase().from(table).select(column, { head: true }).limit(1);
    if (error) problems.push(`${table}.${column} missing — push ${migration} from the truemed-capture repo`);
  }
  const { data: invoker, error: invokerError } = await supabase().rpc("queue_is_security_invoker");
  if (invokerError || invoker !== true) {
    problems.push("requisition_queue is not security_invoker — run supabase/migrations/0015");
  }
  if (problems.length > 0) {
    schemaProblem = problems.join("; ");
    console.error(`[startup] schema problem(s):\n  ${problems.join("\n  ")}`);
  }

  // No background jobs here: the stale-row sweep and the retention purge
  // run in the capture app, which owns the requisitions they act on.
}

/** One JSON line per unhandled server error, for the log store to index. */
export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  const error = err as { message?: unknown; digest?: unknown };
  console.error(
    JSON.stringify({
      event: "request_error",
      path: request.path,
      method: request.method,
      routePath: context.routePath,
      routeType: context.routeType,
      digest: typeof error?.digest === "string" ? error.digest : undefined,
      message: err instanceof Error ? err.message : String(err),
    })
  );
};
