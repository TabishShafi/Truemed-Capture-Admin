// The audit context of one API request: who is acting, what the request was,
// and the audit rows the route recorded while it ran. Held in
// AsyncLocalStorage so recordAccess() anywhere below a route can find it
// without being passed anything. See lib/withAudit.ts, which opens it, and
// lib/accessLog.ts, which fills and flushes it.

import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SessionUser } from "./auth";

/** The outcome stamp every row of a request carries once its response is known. */
export interface AuditStamp {
  outcome: "success" | "failed" | "denied";
  http_status: number;
  error: string | null;
  duration_ms: number;
}

export interface AuditContext {
  method: string;
  /** The route PATTERN ("/api/requisitions/[id]/approve"), never the URL: no ids or query strings. */
  route: string;
  startedAt: number;
  ip: string | null;
  userAgent: string | null;
  /**
   * A request the page made on its own (a poll, a prefetch), not something a
   * person did. Its reads are not recorded; its writes still are.
   */
  background: boolean;
  /** Set by currentSession() the first time the route resolves the caller. */
  actor: SessionUser | null;
  /** The requisition in the URL, when the route is under /api/requisitions/[id]. */
  requisitionId: string | null;
  /** Rows recorded during the request, written with the outcome once it is known. */
  rows: Record<string, unknown>[];
  /** Set when the response has been stamped; rows recorded after that are written at once. */
  stamp: AuditStamp | null;
}

export const auditStore = new AsyncLocalStorage<AuditContext>();

export const currentAuditContext = (): AuditContext | undefined => auditStore.getStore();

/** Called by currentSession(): the request's actor, for rows the route did not attribute itself. */
export function noteAuditActor(user: SessionUser): void {
  const ctx = auditStore.getStore();
  if (ctx && !ctx.actor) ctx.actor = user;
}
