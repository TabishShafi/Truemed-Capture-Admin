// Recording who accessed which patient record.
//
// The system already recorded every CHANGE to a field. It recorded no READS at
// all — a signed-in user could open twenty patients' requisitions and leave
// nothing behind. HIPAA's accounting-of-disclosures requirement is about
// exactly that gap.
//
// Two properties matter more than completeness of detail:
//
//   1. It must never break the request. An audit write that throws would take
//      down the page it was auditing, and the pressure would then be to remove
//      the audit rather than fix it. Failures are logged and swallowed.
//   2. It must never slow the request. Every database call costs ~250ms of
//      network latency here, and a reviewer opens a requisition constantly.
//      The write is fire-and-forget.
//
// Since the 0050 revamp every API route runs inside withAudit() (lib/withAudit.ts):
// rows a route records are held until its response exists and written then,
// stamped with the outcome (success / failed / denied), status, error and
// duration; a route that records nothing gets one generic "request" row. The
// browser adds UI actions through /api/audit/events. Rows are kept 30 days.

import "server-only";
import { supabase } from "./supabase";
import type { SessionUser } from "./auth";
import type { Requisition } from "./types";
import { isFieldResolved } from "./fieldHelpers";
import { currentAuditContext, type AuditContext, type AuditStamp } from "./auditContext";
import type { UiEventProps } from "./auditEvents";

export type AccessAction =
  | "view"
  | "view_document"
  | "resolve_field"
  | "approve"
  | "retry"
  | "delete"
  | "list"
  // A document arriving. Logged once per upload REQUEST, not per requisition
  // it eventually splits into — that split happens asynchronously, after
  // this fires, and before it no requisition_id exists yet to attach to.
  | "upload"
  // A reviewer adding a test or diagnosis row the extractor missed. Recorded
  // like any other write: the resolution rows say what a field became, this says
  // who reached into the record.
  | "add_field"
  // Handing an approved order to the laboratory. The only action here that leaves
  // this system entirely, so it is recorded before the guards run — a refused
  // attempt to transmit a patient's order is as worth knowing as a successful
  // one, and afterwards there is no way to tell one was made.
  | "submit_order"
  // ---- Session boundaries. The only two actions logged with no facility
  // and, for sign_in, no SessionUser yet — see signin/route.ts, which logs
  // this from the raw sign-in response before a profile has been loaded.
  // Never deduplicated: each is a one-time boundary, not a repeat read.
  | "sign_in"
  | "sign_out"
  // A wrong email or password. Same no-SessionUser shape as sign_in — there
  // is no profile to load for credentials that didn't check out — carrying
  // whatever email was typed, real account or not. Never deduplicated:
  // repeated failures against one address ARE the signal this exists for.
  | "sign_in_failed"
  // Enrolling a TOTP factor, or stripping one — self-service (lost
  // authenticator, recovery-origin session required) or admin-assisted.
  // See lib/mfa.ts.
  | "enroll_mfa"
  | "reset_mfa"
  // A request refused for who the actor is, not what they asked for — role
  // too low, or a probe past a tenant boundary that a 404 alone can't be
  // told apart from a genuine miss (see recordIfCrossFacilityProbe() below).
  // One action, not three: AccessTarget.details.reason carries which kind,
  // the same way requisitionDetails() already carries a shape instead of a
  // new column per case. The client-facing response is UNCHANGED either
  // way — this is a server-side record of a check that already ran, never
  // itself a new signal to whoever was refused.
  | "permission_denied"
  // ---- Account lifecycle. Each has a SUBJECT as well as an actor, which is
  // what AccessTarget's targetUserId/targetEmail are for. ----
  | "invite_user"
  | "resend_invite"
  | "revoke_invite"
  | "accept_invite"
  | "change_role"
  // A multi-facility user moving their session to another facility, and an
  // admin changing which facilities a user may work in (migration 0054).
  | "switch_facility"
  | "set_user_facilities"
  | "deactivate_user"
  | "reactivate_user"
  | "password_reset_request"
  | "password_changed"
  // ---- Tenant lifecycle. ----
  | "create_facility"
  | "update_facility"
  // The lab compendium (lib/compendium.ts): a spreadsheet import, and the
  // performing labs a facility orders from.
  | "import_compendium"
  | "delete_compendium_lab"
  | "set_facility_labs"
  | "import_icd10"
  // A super_admin reading a facility that is not their own. TrueMed staff can
  // read any facility's patient records by design; that is a standing
  // all-tenant grant over PHI, and the only thing making it accountable is that
  // every such read leaves a row naming the facility. Deliberately exempt from
  // the deduplication below.
  | "cross_facility_view"
  // Downloading the audit log itself. Worth its own row for the same reason
  // cross_facility_view is: a standing capability over sensitive data is only
  // accountable if using it leaves a trace.
  | "export_audit_log"
  // The daily retention job (lib/retention.ts) deleting a sent order's
  // original upload and raw extractor output. Written by the system, not a
  // person: the actor is RETENTION_ACTOR, with no id and no request.
  | "retention_purge"
  // An API request the route recorded nothing specific for — written by
  // withAudit() with the method, route and outcome, so every request a person
  // makes leaves a row, not only the ones a route remembered to log.
  | "request"
  // A UI action from the browser (lib/auditEvents.ts): the event column names it.
  | "ui_event";

/** Reads: not recorded for a background request (a poll or prefetch) — see AuditContext.background. */
const READ_ACTIONS = new Set<AccessAction>(["view", "view_document", "list", "request"]);

export interface AccessTarget {
  requisitionId?: string | null;
  requisitionNumber?: string | null;
  /**
   * Who the action was done TO, for the account-lifecycle actions.
   *
   * The email is denormalised on purpose: revoking an unaccepted invite deletes
   * the auth user outright, and an audit row naming a dangling uuid answers
   * nothing. Captured as text at the time, like approved_by.
   */
  targetUserId?: string | null;
  targetEmail?: string | null;
  /**
   * Which facility the action concerned. On cross_facility_view this is the
   * facility being READ, not the actor's own — that difference is the entire
   * point of the row.
   */
  facilityId?: string | null;
  /**
   * Only for sign_in: the fresh session's id, extracted from the just-issued
   * JWT before a SessionUser exists to carry it (see signin/route.ts). Every
   * other call site's session_id comes from `user.sessionId` instead — see
   * recordAccess() below. Ignored when `user` is already a SessionUser.
   */
  sessionId?: string | null;
  /**
   * State of the record at this moment — build it with requisitionDetails()
   * below rather than by hand, so the no-PHI rule lives in one place.
   */
  details?: AccessDetails | null;
  /**
   * Ties this row to a bulk operation. Generate ONE id per operation (e.g.
   * `crypto.randomUUID()`) and pass the same value into every row it
   * produces — not derived from session_id or timing, both of which the
   * admin UI's grouping could otherwise get wrong for two rapid bulk actions
   * in one sitting.
   */
  batchId?: string | null;
}

/**
 * The minimum needed to attribute a row. A real SessionUser satisfies this
 * with no changes at any of the existing call sites; the second shape is for
 * account-lifecycle events with no session at all — a forgot-password request
 * is, by definition, made by someone not signed in.
 */
export type AccessActor = SessionUser | { id: string | null; email: string };

/**
 * What the record looked like when it was touched — see migration 0025.
 *
 * NOTHING IDENTIFYING BELONGS IN THIS SHAPE. Counts, statuses and confidences
 * only: never a field name, never a field value. access_log is readable by
 * every facility_admin for their own facility (0020's policy), which is a
 * deliberately wider audience than the requisition itself, so a copy of the
 * record here would widen who can read patient data. That is also why
 * documentConfidenceReason is absent while documentConfidence is present —
 * the reason text names the fields it is talking about (see its own comment
 * in types.ts) and so is patient information; the bare confidence is not.
 */
export interface AccessDetails {
  /** upload only — what the requisition's extraction billed, in Reducto credits (the full split share is on the Usage tab). */
  credits?: number;
  /** ui_event only — the action's identifiers, already cleaned by cleanProps(). */
  ui?: UiEventProps;
  /** retention_purge: which stored files were deleted, which kept, and the period applied. */
  filesRemoved?: string[];
  filesKept?: string[];
  retentionDays?: number;
  /** import_compendium: the performing labs replaced and their row counts. */
  labs?: { name: string; entries: number }[];
  /** set_facility_labs: the facility's labs, in preference order. */
  labIds?: string[];
  /** import_icd10: how many codes the file held. */
  codes?: number;
  fields?: { total: number; matched: number; conflicts: number; resolved: number };
  /**
   * The same four buckets, by field NAME (schema id or dynamic row name such
   * as "Diagnosis 2") — never a value. An administrator can then see WHICH
   * fields needed a person, not just how many.
   */
  fieldNames?: { review: string[]; found: string[]; empty: string[]; resolved: string[] };
  /** resolve_field / add_field only — the one field the action touched. */
  field?: string;
  status?: string;
  documentConfidence?: string;
  pages?: number;
  /** permission_denied only — which check refused the request. See AccessAction's own comment on that value. */
  reason?:
    | "role_too_low"
    | "cross_facility_admin_action"
    | "peer_admin_action"
    | "cross_facility_requisition_probe"
    | "no_facility_access"
    | "mfa_reset_refused"
    | "locked"
    | "no_profile"
    | "inactive"
    | "facility_inactive";
  /** permission_denied + reason "role_too_low" only — the role requireMinRole() needed. */
  requiredRole?: string;
  /** cross_facility_requisition_probe only — whose record was probed. */
  targetFacilityId?: string;
  /** submit_order only — whether ?resubmit=1 forced a resend. */
  resubmit?: boolean;
  /** submit_order only — which of Project One's order APIs it went to. */
  api?: "createorder" | "ce";
  /** update_facility only — which settings changed. */
  changed?: string[];
  /** export_audit_log only. */
  rowCount?: number;
  truncated?: boolean;
}

/**
 * Builds that snapshot from a requisition the caller already has in hand.
 *
 * Costs nothing where the record is already loaded, which is every call site
 * this is used from — see the note on each. Prefers the fieldSummary the queue
 * view already computes in SQL, and counts the fields directly otherwise,
 * because fieldSummary is only attached to queue LISTINGS and not to a single
 * loaded requisition. Both paths use the same definitions the view does, via
 * isFieldResolved() — "matched" counts majority-wins as agreement, because the
 * configured rule is that 2 of 3 is accepted without a person.
 */
export function requisitionDetails(requisition: Requisition): AccessDetails {
  const fields = requisition.fieldSummary ?? {
    total: requisition.fields.length,
    matched: requisition.fields.filter((f) => f.autoStatus === "match" || f.autoStatus === "majority").length,
    conflicts: requisition.fields.filter((f) => f.autoStatus === "mismatch" || f.autoStatus === "engine_error").length,
    resolved: requisition.fields.filter(isFieldResolved).length,
  };

  const source = requisition.source;
  const pages = requisition.pageRenders?.length ?? (source ? source.pageTo - source.pageFrom + 1 : undefined);

  // Names only when the fields themselves were loaded (a queue listing
  // carries counts, not rows). A field is in exactly one bucket.
  const fieldNames = requisition.fields.length
    ? requisition.fields.reduce(
        (acc, f) => {
          if (f.resolutions.length > 0) acc.resolved.push(f.name);
          else if (f.autoStatus === "mismatch" || f.autoStatus === "engine_error") acc.review.push(f.name);
          else if (f.engineA.value === null || f.engineA.value === "") acc.empty.push(f.name);
          else acc.found.push(f.name);
          return acc;
        },
        { review: [] as string[], found: [] as string[], empty: [] as string[], resolved: [] as string[] }
      )
    : undefined;

  return {
    fields,
    fieldNames,
    status: requisition.status,
    documentConfidence: requisition.documentConfidence ?? undefined,
    pages,
  };
}

/**
 * First hop of x-forwarded-for (the client's own address in a proxy chain),
 * falling back to x-real-ip. Neither is guaranteed present or well-formed —
 * this is a courtesy for the audit log's detail view, not something anything
 * else in the app depends on, so a missing or malformed value just becomes
 * null rather than anything that could fail the insert below.
 */
/**
 * The LAST hop of X-Forwarded-For, not the first. The first entry is whatever
 * the client chose to send; the last was appended by the load balancer in
 * front of this app and is the one address it actually saw. Assumes exactly
 * one trusted proxy, which is the ECS/ALB shape this deploys to.
 *
 * ONLY when TRUSTED_PROXY=1 says that proxy is there. Reached directly, every
 * forwarded header is the client's own: rotating it gave unlimited password
 * guesses past the login throttle, and any value could be stamped into the
 * audit log. With no trusted proxy the address is simply unknown.
 */
export function clientIp(h: Headers): string | null {
  if (process.env.TRUSTED_PROXY !== "1") return null;
  const forwarded = h.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return h.get("x-real-ip");
}

/** Records an access. Never awaited by callers, never throws. See recordAccessSync. */
export function recordAccess(
  user: AccessActor,
  action: AccessAction,
  target: AccessTarget = {}
): void {
  void recordAccessSync(user, action, target);
}

/**
 * The same write, AWAITED. For the actions that change a record — approve,
 * submit, delete, retry, resolve — the audit row is part of the action, and a
 * process that dies between the mutation and the insert has an unrecorded
 * mutation. Reads stay fire-and-forget through recordAccess(). Still never
 * throws: a failed audit write is logged, and the request continues.
 *
 * INSIDE AN API REQUEST (withAudit), the row is held until the response is
 * known and written then, stamped with the outcome — so a row recorded before
 * a guard refused the request says "failed", not what the route hoped. Every
 * read is recorded: the old 30-second / hourly thinning is gone, because the
 * log now answers "what did this person do, step by step". Polls and
 * prefetches are marked background by the page and leave no read rows.
 *
 * OUTSIDE A REQUEST (the retention job), it is written at once.
 */
export async function recordAccessSync(
  user: AccessActor,
  action: AccessAction,
  target: AccessTarget = {}
): Promise<void> {
  const ctx = currentAuditContext();
  if (ctx?.background && READ_ACTIONS.has(action)) return;

  const row = buildRow(user, action, target, ctx);
  // Held for the response's outcome, unless that is already known (a row
  // recorded from a .then() that outlived the handler).
  if (ctx && !ctx.stamp) {
    ctx.rows.push(row);
    return;
  }
  await insertAccessRows([ctx?.stamp ? { ...row, ...stampColumns(ctx, ctx.stamp, action) } : row]);
}

/** One access_log row, before the request's outcome is known. */
function buildRow(user: AccessActor, action: AccessAction, target: AccessTarget, ctx: AuditContext | undefined): Record<string, unknown> {
  // Prefer the actor's own session (every real call site), fall back to an
  // explicit target.sessionId only for sign_in, whose actor isn't a
  // SessionUser yet at the point it's logged.
  const sessionId = "sessionId" in user ? user.sessionId : (target.sessionId ?? null);
  // Same shape: a real SessionUser carries its own role; the actor-only shape
  // (sign_in, sign_in_failed, a forgot-password request) has none because no
  // profile has been loaded — there is nothing to be wrong about yet.
  const actorRole = "role" in user ? user.role : null;
  return {
    user_id: user.id,
    user_email: user.email,
    action,
    requisition_id: target.requisitionId ?? null,
    requisition_number: target.requisitionNumber ?? null,
    target_user_id: target.targetUserId ?? null,
    target_email: target.targetEmail ?? null,
    facility_id: target.facilityId ?? null,
    session_id: sessionId,
    // From the request withAudit() captured; no request (the retention job), no address.
    ip_address: ctx?.ip ?? null,
    user_agent: ctx?.userAgent ?? null,
    details: target.details ?? null,
    actor_role: actorRole,
    batch_id: target.batchId ?? null,
  };
}

/** The columns a request's outcome adds to each of its rows. A refusal row is "denied" whatever the status. */
function stampColumns(ctx: AuditContext, stamp: AuditStamp, action: unknown): Record<string, unknown> {
  return {
    // When the request arrived, not when its row was written: reads are
    // written in the background, and the log must keep the order things happened.
    at: new Date(ctx.startedAt).toISOString(),
    method: ctx.method,
    route: ctx.route,
    outcome: action === "permission_denied" || action === "sign_in_failed" ? "denied" : stamp.outcome,
    http_status: stamp.http_status,
    error: stamp.error,
    duration_ms: stamp.duration_ms,
  };
}

/** 401/403 are refusals of the caller; any other 4xx/5xx is a failure. */
export function outcomeOf(status: number): AuditStamp["outcome"] {
  if (status === 401 || status === 403) return "denied";
  return status >= 400 ? "failed" : "success";
}

/**
 * Writes a finished request's rows, stamped with its outcome. Called by
 * withAudit() once the response exists. A request that recorded nothing gets
 * one generic "request" row, so every request a signed-in person makes leaves
 * a trace — except background ones, and requests with no known caller (the
 * sign-in page before sign-in, which records its own attempts).
 */
export async function flushAudit(ctx: AuditContext, status: number, error: string | null): Promise<void> {
  const stamp: AuditStamp = { outcome: outcomeOf(status), http_status: status, error, duration_ms: Date.now() - ctx.startedAt };
  ctx.stamp = stamp;
  const rows = ctx.rows.splice(0);
  if (rows.length === 0 && ctx.actor && !ctx.background) {
    rows.push(buildRow(ctx.actor, "request", { requisitionId: ctx.requisitionId, facilityId: ctx.actor.facilityId }, ctx));
  }
  if (rows.length === 0) return;
  const write = insertAccessRows(rows.map((r) => ({ ...r, ...stampColumns(ctx, stamp, r.action) })));
  // A change and its audit row land together, so the response waits for them.
  // Reads do not: each insert costs a database round trip (~250ms here), and
  // opening a record or searching a list must not pay it — same trade as ever.
  if (rows.some((r) => !READ_ACTIONS.has(r.action as AccessAction))) await write;
  else void write;
}

/** The insert itself. Never throws: a failed audit write is logged loudly and swallowed. */
export async function insertAccessRows(rows: Record<string, unknown>[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    const { error } = await supabase().from("access_log").insert(rows);
    // Surfaced loudly in the server log: a silently failing audit trail is
    // worse than none, because it looks like one.
    if (error) console.error(`[audit] FAILED to record ${rows.map((r) => r.action).join(", ")}: ${error.message}`);
  } catch (err) {
    console.error(`[audit] FAILED to record ${rows.map((r) => r.action).join(", ")}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Which facility owns a requisition id, under the SERVICE ROLE — bypasses
 * RLS. One column only, deliberately: getRequisitionUnscoped() (lib/db.ts)
 * would answer this too, but it hydrates the entire requisition including
 * every field, which would pull real patient data into memory just to
 * discard it for a check that only ever needs to know who owns the row.
 */
async function requisitionFacilityUnscoped(id: string): Promise<string | null> {
  const { data } = await supabase().from("requisitions").select("facility_id").eq("id", id).maybeSingle();
  return (data as { facility_id: string } | null)?.facility_id ?? null;
}

/**
 * Call this from a requisition-by-id route's 404 branch, after
 * getRequisition(scope, id) has already come back empty.
 *
 * A row in another facility comes back exactly the same as one that never
 * existed — RLS filters it out before the app sees it (see getRequisition's
 * own comment in lib/db.ts) — which is the right answer to GIVE the caller: a
 * 403 here would confirm the record exists. This is the other half of that
 * design: knowing the difference server-side, without changing what the
 * caller gets back.
 *
 * Fire-and-forget, exactly like recordAccess() itself — the 404 response
 * must not wait on this. Swallows its own errors for the same reason.
 */
export function recordIfCrossFacilityProbe(user: SessionUser, requisitionId: string): void {
  // super_admin has no facility of their own — every requisition they can
  // reach is already logged as cross_facility_view on the read path itself,
  // so there is nothing extra for a 404 here to mean.
  if (!user.facilityId) return;

  requisitionFacilityUnscoped(requisitionId)
    .then((owningFacilityId) => {
      if (owningFacilityId && owningFacilityId !== user.facilityId) {
        // Attributed to the PROBER's facility, so their own administrator
        // sees it. Filed under the target's, it showed up only for the
        // facility that was probed, who can do nothing about it.
        recordAccess(user, "permission_denied", {
          requisitionId,
          facilityId: user.facilityId,
          details: { reason: "cross_facility_requisition_probe", targetFacilityId: owningFacilityId },
        });
      }
    })
    .catch((err) => {
      console.error(`[audit] cross-facility probe check failed for ${requisitionId}: ${err instanceof Error ? err.message : String(err)}`);
    });
}
