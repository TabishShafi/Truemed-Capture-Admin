// Wraps an API route handler so every request is audited with its outcome.
//
// Each exported handler is `export const POST = withAudit("/api/...", POST_handler)`.
// The wrapper opens an audit context (lib/auditContext.ts), runs the handler
// inside it, and once the response exists writes the rows the handler
// recorded — or one generic "request" row if it recorded none — stamped with
// success / failed / denied, the status, the error message and the duration.
// The response is returned only after that write, so an action and its audit
// row land together, as recordAccessSync() always intended.
//
// Not wrapped: /api/health (the load balancer's probe) and /api/audit/events
// (which writes the browser's rows itself).

import "server-only";
import { auditStore, type AuditContext } from "./auditContext";
import { clientIp, flushAudit } from "./accessLog";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The message a failed JSON response carries, trimmed. Error messages name fields, never values. */
async function errorOf(response: Response): Promise<string | null> {
  if (!(response.headers.get("content-type") ?? "").includes("json")) return null;
  try {
    const body = (await response.clone().json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error.slice(0, 300) : null;
  } catch {
    return null;
  }
}

export function withAudit<Args extends unknown[]>(route: string, handler: (...args: Args) => Promise<Response>) {
  return async (...args: Args): Promise<Response> => {
    // Next always passes the request first, even to a handler declared with no parameters.
    const request = args[0] as Request;
    const url = new URL(request.url);
    const id = route.startsWith("/api/requisitions/[id]") ? url.pathname.split("/")[3] : null;
    const ctx: AuditContext = {
      method: request.method,
      route,
      startedAt: Date.now(),
      ip: clientIp(request.headers),
      userAgent: request.headers.get("user-agent"),
      background:
        request.headers.get("x-audit-background") === "1" ||
        request.headers.get("x-prefetch") === "1" ||
        url.searchParams.get("prefetch") === "1",
      actor: null,
      requisitionId: id && UUID.test(id) ? id : null,
      rows: [],
      stamp: null,
    };

    let response: Response;
    try {
      response = await auditStore.run(ctx, () => handler(...args));
    } catch (err) {
      // The handler threw: Next answers 500. Recorded as such, then rethrown unchanged.
      await flushAudit(ctx, 500, (err instanceof Error ? err.message : String(err)).slice(0, 300));
      throw err;
    }
    await flushAudit(ctx, response.status, response.status >= 400 ? await errorOf(response) : null);
    return response;
  };
}
