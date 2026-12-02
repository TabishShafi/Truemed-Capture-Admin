import { supabase } from "@/lib/supabase"; // eslint-disable-line no-restricted-imports -- no session here; a liveness probe under the service role, reading nothing
import { schemaStatus } from "@/instrumentation";

/**
 * What the load balancer asks. "ok" means the process is up AND can reach the
 * database with the schema it was built for; anything less is 503 so a bad
 * deploy is drained instead of serving 500s. Two seconds is the whole budget:
 * a health check that hangs is worse than one that fails.
 */
export async function GET() {
  const schemaProblem = schemaStatus();
  const { error } = await supabase()
    .from("facilities")
    .select("id", { head: true, count: "exact" })
    .limit(1)
    .abortSignal(AbortSignal.timeout(2000));
  if (error || schemaProblem) {
    return Response.json(
      { status: "degraded", database: error ? "unreachable" : "ok", schema: schemaProblem ?? "ok" },
      { status: 503 }
    );
  }
  return Response.json({ status: "ok", build: process.env.GIT_SHA ?? null });
}
