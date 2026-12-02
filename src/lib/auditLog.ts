// Reads for the admin audit-log viewer. SERVICE ROLE, SERVER ONLY.
//
// Same posture as adminStats.ts/profiles.ts: an admin screen has no
// ReadScope-shaped session client to plumb through, and the caller is
// already confirmed facility_admin+ by the route before this is called. The
// SELECT policy added in 0020_access_log_read.sql is the backstop the
// original design comment on access_log called for ("read by an auditor
// with direct database access"), not the path this file relies on — that
// would be a second, inconsistent enforcement style next to every other
// admin data read in this app.

import "server-only";
import { supabase } from "./supabase";
import type { AccessAction, AccessDetails } from "./accessLog";

export interface AuditLogEntry {
  id: string;
  at: string;
  /** The actor's id — for "all activity by this person". Null for anonymous rows (a failed sign-in). */
  userId: string | null;
  userEmail: string | null;
  action: AccessAction;
  requisitionNumber: string | null;
  targetEmail: string | null;
  /** Only meaningful on a super_admin's all-facility view — see AuditLogPanel.tsx. */
  facilityId: string | null;
  /** Null for every row written before 0021_access_log_sessions.sql shipped. */
  sessionId: string | null;
  /** Null for every row written before 0024_access_log_ip.sql shipped, or when neither header was present. */
  ipAddress: string | null;
  userAgent: string | null;
  /**
   * The record's state when it was touched — counts only, never field names or
   * values (see 0025 and AccessDetails). Null for every row written before
   * 0025 shipped, and for every action that concerns no requisition.
   */
  details: AccessDetails | null;
  /** The actor's role AT THE TIME — not looked up live, so a later role change never rewrites history. Null for rows before 0027 and for actor-only events with no profile yet. */
  actorRole: string | null;
  /** Ties this row to a bulk operation (e.g. bulk delete) — see AccessTarget.batchId. Null outside a batch. */
  batchId: string | null;
  /** 0050: whether it worked. Rows before 0050 read "success" — the old log recorded nothing else. */
  outcome: "success" | "failed" | "denied";
  httpStatus: number | null;
  /** The response's error message when it failed — names fields, never values. */
  error: string | null;
  durationMs: number | null;
  method: string | null;
  /** The route pattern, e.g. "/api/requisitions/[id]/approve". Null for UI events. */
  route: string | null;
  /** "server" (an API request) or "client" (a UI action in the browser). */
  source: "server" | "client";
  /** A UI action's name (lib/auditEvents.ts); null for server rows. */
  event: string | null;
}

const AUDIT_LOG_SELECT =
  "id, at, user_id, user_email, action, requisition_number, target_email, facility_id, session_id, ip_address, user_agent, details, actor_role, batch_id, " +
  "outcome, http_status, error, duration_ms, method, route, source, event";

interface AuditLogRow {
  id: string;
  at: string;
  user_id: string | null;
  user_email: string | null;
  action: AccessAction;
  requisition_number: string | null;
  target_email: string | null;
  facility_id: string | null;
  session_id: string | null;
  ip_address: string | null;
  user_agent: string | null;
  details: AccessDetails | null;
  actor_role: string | null;
  batch_id: string | null;
  outcome: AuditLogEntry["outcome"];
  http_status: number | null;
  error: string | null;
  duration_ms: number | null;
  method: string | null;
  route: string | null;
  source: AuditLogEntry["source"];
  event: string | null;
}

function toAuditLogEntry(r: AuditLogRow): AuditLogEntry {
  return {
    id: r.id,
    at: r.at,
    userId: r.user_id,
    userEmail: r.user_email,
    action: r.action,
    requisitionNumber: r.requisition_number,
    targetEmail: r.target_email,
    facilityId: r.facility_id,
    sessionId: r.session_id,
    ipAddress: r.ip_address,
    userAgent: r.user_agent,
    details: r.details,
    actorRole: r.actor_role,
    batchId: r.batch_id,
    outcome: r.outcome,
    httpStatus: r.http_status,
    error: r.error,
    durationMs: r.duration_ms,
    method: r.method,
    route: r.route,
    source: r.source,
    event: r.event,
  };
}

export interface AuditLogPage {
  entries: AuditLogEntry[];
  /** Pass back as `cursor` to load the next page; null when this was the last one. */
  nextCursor: string | null;
}

const PAGE_SIZE = 50;

/**
 * `facilityId: null` means system-wide — only ever passed by a route that has
 * already confirmed the caller IS a super_admin, same contract as
 * getOverview() in adminStats.ts.
 *
 * Cursor-paginated on `at` (descending) rather than offset: an audit log is
 * append-only and read newest-first, so a cursor never skips or repeats a
 * row the way an offset would when new rows land between page loads.
 */
export interface AuditLogFilters {
  facilityId: string | null;
  action?: AccessAction | null;
  /** Filters on the actor, not the target — see AuditLogPanel.tsx's "Actor" column. */
  userId?: string | null;
  sessionId?: string | null;
  requisitionNumber?: string | null;
  /** Inclusive UTC calendar-day bounds ("2026-09-09"), same UTC-naive convention adminStats.ts already uses. */
  from?: string | null;
  to?: string | null;
  /** "problems" = failed or denied; otherwise one exact outcome. */
  outcome?: "problems" | "success" | "failed" | "denied" | null;
  source?: "server" | "client" | null;
}

/** The filters every list, export and count applies, in one place. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyFilters<Q extends { eq: any; gte: any; lt: any; neq: any }>(query: Q, opts: AuditLogFilters): Q {
  let q = query;
  if (opts.facilityId) q = q.eq("facility_id", opts.facilityId);
  if (opts.action) q = q.eq("action", opts.action);
  if (opts.userId) q = q.eq("user_id", opts.userId);
  if (opts.sessionId) q = q.eq("session_id", opts.sessionId);
  // Exact, not fuzzy — a requisition number is an identifier someone types
  // or pastes, not a search term.
  if (opts.requisitionNumber) q = q.eq("requisition_number", opts.requisitionNumber);
  if (opts.from) q = q.gte("at", opts.from);
  // Exclusive of the NEXT day's start, so `to` reads as "through the end of
  // this calendar day" rather than midnight at its start.
  if (opts.to) q = q.lt("at", nextDay(opts.to));
  if (opts.outcome === "problems") q = q.neq("outcome", "success");
  else if (opts.outcome) q = q.eq("outcome", opts.outcome);
  if (opts.source) q = q.eq("source", opts.source);
  return q;
}

export async function listAuditLog(opts: AuditLogFilters & { cursor?: string | null }): Promise<AuditLogPage> {
  // Ordered on (at, id), and the cursor carries both: two rows written in the
  // same millisecond (every bulk delete does this) straddled a page boundary
  // and the second was skipped by `at < cursor`.
  let query = applyFilters(
    supabase()
      .from("access_log")
      .select(AUDIT_LOG_SELECT)
      .order("at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PAGE_SIZE + 1),
    opts
  );
  if (opts.cursor) {
    const [at, id] = opts.cursor.split("|");
    query = id ? query.or(`at.lt.${at},and(at.eq.${at},id.lt.${id})`) : query.lt("at", at);
  }

  const { data, error } = await query;
  if (error) throw new Error(`listAuditLog: ${error.message}`);

  const rows = (data ?? []) as unknown as AuditLogRow[];
  const hasMore = rows.length > PAGE_SIZE;
  const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const last = page[page.length - 1];

  return {
    entries: page.map(toAuditLogEntry),
    nextCursor: hasMore ? `${last.at}|${last.id}` : null,
  };
}

/**
 * Everything matching the filter, for CSV export — not one page. Follows
 * lib/db.ts's fetchRequisitionList precedent of an unpaginated read for a
 * bulk operation, capped here rather than left open-ended: an export with no
 * bound at all could return years of history in one response. `truncated`
 * tells the caller the cap was hit, so it can say so rather than silently
 * handing back an incomplete file.
 */
export async function listAuditLogAll(
  opts: AuditLogFilters,
  cap = 10_000
): Promise<{ entries: AuditLogEntry[]; truncated: boolean }> {
  const query = applyFilters(supabase().from("access_log").select(AUDIT_LOG_SELECT).order("at", { ascending: false }).limit(cap + 1), opts);

  const { data, error } = await query;
  if (error) throw new Error(`listAuditLogAll: ${error.message}`);

  const rows = (data ?? []) as unknown as AuditLogRow[];
  const truncated = rows.length > cap;
  const page = truncated ? rows.slice(0, cap) : rows;

  return { entries: page.map(toAuditLogEntry), truncated };
}

/**
 * Requisition numbers for the browser's UI events (api/audit/events), limited
 * to requisitions in `facilityId` — null means any facility (super_admin). An
 * id outside the caller's facility is simply absent from the result, so a page
 * cannot attach another facility's record to its own log.
 */
export async function requisitionLabelsFor(
  ids: string[],
  facilityId: string | null
): Promise<Map<string, { number: string | null; facilityId: string | null }>> {
  const out = new Map<string, { number: string | null; facilityId: string | null }>();
  if (ids.length === 0) return out;
  let q = supabase().from("requisitions").select("id, requisition_number, facility_id").in("id", ids);
  if (facilityId) q = q.eq("facility_id", facilityId);
  const { data, error } = await q;
  if (error) throw new Error(`requisitionLabelsFor: ${error.message}`);
  for (const r of (data ?? []) as { id: string; requisition_number: string | null; facility_id: string | null }[]) {
    out.set(r.id, { number: r.requisition_number, facilityId: r.facility_id });
  }
  return out;
}

/**
 * One entry and its context: up to `around` rows either side of it in the same
 * session (or, with no session, by the same person), oldest first — what the
 * detail page shows as "what happened before and after". `facilityId` scopes
 * both reads exactly as the list does; null means every facility (super_admin).
 */
export async function getAuditEntry(
  id: string,
  facilityId: string | null,
  around = 10
): Promise<{ entry: AuditLogEntry; timeline: AuditLogEntry[] } | null> {
  let q = supabase().from("access_log").select(AUDIT_LOG_SELECT).eq("id", id);
  if (facilityId) q = q.eq("facility_id", facilityId);
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(`getAuditEntry: ${error.message}`);
  if (!data) return null;
  const entry = toAuditLogEntry(data as unknown as AuditLogRow);

  const sameThread = () => {
    let t = supabase().from("access_log").select(AUDIT_LOG_SELECT);
    if (facilityId) t = t.eq("facility_id", facilityId);
    return entry.sessionId ? t.eq("session_id", entry.sessionId) : t.eq("user_email", entry.userEmail ?? "");
  };
  const [before, after] = await Promise.all([
    sameThread().lt("at", entry.at).order("at", { ascending: false }).limit(around),
    sameThread().gt("at", entry.at).order("at", { ascending: true }).limit(around),
  ]);
  if (before.error) throw new Error(`getAuditEntry: ${before.error.message}`);
  if (after.error) throw new Error(`getAuditEntry: ${after.error.message}`);
  const timeline = [
    ...((before.data ?? []) as unknown as AuditLogRow[]).reverse(),
    data as unknown as AuditLogRow,
    ...((after.data ?? []) as unknown as AuditLogRow[]),
  ].map(toAuditLogEntry);
  return { entry, timeline };
}

/**
 * 400 for a malformed `from`/`to`/`cursor`, or null when they are usable.
 * These land verbatim in PostgREST filters, where "2026-09-" becomes a
 * database error surfaced as a 500 rather than the caller's mistake.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function badDateParams(params: URLSearchParams): Response | null {
  for (const key of ["from", "to"]) {
    const v = params.get(key);
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      return Response.json({ error: `${key} must be a date like 2026-09-18` }, { status: 400 });
    }
  }
  // Both halves: the id half is interpolated into a PostgREST filter, and an
  // unchecked one reached the database as a parse error (a 500) — or, in
  // principle, as extra filter clauses.
  const cursor = params.get("cursor");
  if (cursor) {
    const [at, id] = cursor.split("|");
    if (Number.isNaN(Date.parse(at)) || (id !== undefined && !UUID_RE.test(id))) {
      return Response.json({ error: "Invalid cursor" }, { status: 400 });
    }
  }
  const outcome = params.get("outcome");
  if (outcome && !["problems", "success", "failed", "denied"].includes(outcome)) {
    return Response.json({ error: "outcome must be problems, success, failed or denied" }, { status: 400 });
  }
  const source = params.get("source");
  if (source && source !== "server" && source !== "client") {
    return Response.json({ error: "source must be server or client" }, { status: 400 });
  }
  for (const key of ["userId", "sessionId"] as const) {
    const v = params.get(key);
    if (v && !UUID_RE.test(v)) return Response.json({ error: `${key} must be a UUID` }, { status: 400 });
  }
  return null;
}

function nextDay(dateKey: string): string {
  const d = new Date(`${dateKey}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export interface AuditSession {
  sessionId: string;
  userId: string;
  userEmail: string | null;
  facilityId: string | null;
  startedAt: string;
  lastActivityAt: string;
  eventCount: number;
  signedOut: boolean;
}

export interface AuditSessionPage {
  sessions: AuditSession[];
  nextCursor: string | null;
}

/**
 * Reads access_log_sessions (0021's view) — grouped in Postgres, not here,
 * for the same "this table can grow large" reason the view itself is a view
 * and not JS-side aggregation. Cursor-paginated on started_at, same
 * newest-first contract as listAuditLog.
 */
export async function listSessions(opts: {
  facilityId: string | null;
  userId?: string | null;
  from?: string | null;
  to?: string | null;
  cursor?: string | null;
}): Promise<AuditSessionPage> {
  let query = supabase()
    .from("access_log_sessions")
    .select("session_id, user_id, user_email, facility_id, started_at, last_activity_at, event_count, signed_out")
    .order("started_at", { ascending: false })
    .limit(PAGE_SIZE + 1);

  if (opts.facilityId) query = query.eq("facility_id", opts.facilityId);
  if (opts.userId) query = query.eq("user_id", opts.userId);
  if (opts.from) query = query.gte("started_at", opts.from);
  if (opts.to) query = query.lt("started_at", nextDay(opts.to));
  if (opts.cursor) query = query.lt("started_at", opts.cursor);

  const { data, error } = await query;
  if (error) throw new Error(`listSessions: ${error.message}`);

  const rows = (data ?? []) as {
    session_id: string;
    user_id: string;
    user_email: string | null;
    facility_id: string | null;
    started_at: string;
    last_activity_at: string;
    event_count: number;
    signed_out: boolean;
  }[];

  const hasMore = rows.length > PAGE_SIZE;
  const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;

  return {
    sessions: page.map((r) => ({
      sessionId: r.session_id,
      userId: r.user_id,
      userEmail: r.user_email,
      facilityId: r.facility_id,
      startedAt: r.started_at,
      lastActivityAt: r.last_activity_at,
      eventCount: r.event_count,
      signedOut: r.signed_out,
    })),
    nextCursor: hasMore ? page[page.length - 1].started_at : null,
  };
}
