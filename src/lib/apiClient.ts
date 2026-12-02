import type { CompendiumItem, CreateOrderSubmission, FacilityConfig, ResolvedSource, Requisition, RequisitionField } from "./types";
import type { AppRole } from "./roles";
import type { AccessAction, AccessDetails } from "./accessLog";

/**
 * Set once signOut() has started. Polls still in flight then come back
 * "signed out" — expected, not an expiry — and must not redirect to
 * /login?expired=1 ("your last change may not have saved") over the sign-out.
 */
let signingOut = false;

async function parseOrThrow<T>(response: Response): Promise<T> {
  // A gateway timeout or a crashed route answers with HTML, not JSON; the
  // status line below is a better message than a JSON parse error.
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    // A session that ended — expired, signed out, or revoked — is not an
    // error worth showing anyone: the only thing to do about it is sign in
    // again. Without this, every screen rendered its own raw "Not signed in"
    // where a login page belonged, and any call whose .catch() was missing
    // threw into the void instead.
    //
    // Keyed on `code`, never on the 401 status alone: a wrong TOTP code is
    // also a 401 (see /api/auth/mfa/verify), and bouncing someone to /login
    // for a typo'd 6-digit code would be its own bug. Only the two places
    // that emit code "signed_out" — proxy.ts and lib/auth.ts's deny() —
    // redirect here.
    if (body?.code === "signed_out" && typeof window !== "undefined") {
      if (signingOut) return new Promise<T>(() => {});
      // `expired` seeds the login page's explanation; `next` brings them back
      // to the screen they were on.
      window.location.href = `/login?expired=1&next=${encodeURIComponent(window.location.pathname)}`;
      // Never resolves: the navigation above is already underway, and
      // resolving would let the caller carry on rendering against a session
      // that is gone.
      return new Promise<T>(() => {});
    }
    // The body rides along: a refusal can carry detail a caller acts on
    // (approve's unresolvedFieldIds — which fields to send the cursor to).
    throw Object.assign(new Error(body?.error || `Request failed: ${response.status} ${response.statusText}`.trim()), { body });
  }
  return body as T;
}

export interface ActiveUpload {
  uploadId: string;
  filename: string;
  startedAt: string;
  cancelling: boolean;
  /** Running Deep Extract — shown as "Digging deeper" rather than "Extracting data". */
  deep: boolean;
  /** How detection cut the document; null for a single requisition. */
  ranges?: Array<{ from: number; to: number }> | null;
}

/**
 * Marks a request the page made on its own — a poll, a refresh after an
 * action, a lookup nobody asked for — so the audit log records what a person
 * did rather than every tick of a timer. Writes are recorded regardless.
 */
const BACKGROUND = { "X-Audit-Background": "1" } as const;

export async function fetchRequisitions(opts: { background?: boolean } = {}): Promise<{
  requisitions: Requisition[];
  activeUploads: ActiveUpload[];
  pendingUploads: PendingSplit[];
  /** The server's listing cap was hit — the oldest rows are not in `requisitions`. */
  truncated: boolean;
}> {
  const res = await fetch("/api/requisitions", opts.background ? { headers: BACKGROUND } : undefined);
  const body = await parseOrThrow<{
    requisitions: Requisition[];
    activeUploads?: ActiveUpload[];
    pendingUploads?: PendingSplit[];
    truncated?: boolean;
  }>(res);
  return {
    requisitions: body.requisitions,
    activeUploads: body.activeUploads ?? [],
    pendingUploads: body.pendingUploads ?? [],
    truncated: body.truncated === true,
  };
}

/** Stops every upload still being processed. Requisitions already extracted are kept. */
export async function cancelAllUploads(): Promise<{ cancelled: number }> {
  const res = await fetch("/api/uploads/cancel-all", { method: "POST" });
  const body = await parseOrThrow<{ cancelled: number }>(res);
  return { cancelled: body.cancelled };
}

/** Removes a requisition and everything stored for it. */
export async function deleteRequisition(id: string): Promise<void> {
  const res = await fetch(`/api/requisitions/${id}`, { method: "DELETE" });
  await parseOrThrow(res);
}

/**
 * Who is signed in, for the UI.
 *
 * `role` and `facilityId` are for deciding what to RENDER and nothing else.
 * They arrived over the network, so they can be edited; every privileged action
 * is re-checked server-side. See the note on /api/auth/me.
 */
export interface CurrentUser {
  id: string;
  email: string;
  displayName: string;
  role: AppRole;
  facilityId: string | null;
  facilityName: string | null;
  /** Facilities they may switch between (migration 0054); over 1 offers the picker. 0 for TrueMed admins. */
  facilityCount: number;
  /** An invited account with a session but no password yet. */
  mustSetPassword: boolean;
  /** Account has a verified factor, but THIS session hasn't cleared its challenge yet. */
  mustVerifyMfa: boolean;
  /** MFA_REQUIRED is on, the enrollment grace period has ended, and no factor exists yet. */
  mustEnrollMfa: boolean;
  /** This session was established via a clicked recovery/invite email link, not a password grant. */
  isRecoveryOrigin: boolean;
  /** Cross-references this browser's own session against the admin audit log's Sessions view. */
  sessionId: string;
  /** How many columns the review screen's field list renders in (1-3). */
  reviewColumns: number;
  /** Their own pages-to-scan override; null = the facility default (lib/scanPages.ts). */
  scanPages: number[] | null;
  /** The facility's default; null = every page. */
  facilityScanPages: number[] | null;
}

export async function fetchCurrentUser(): Promise<CurrentUser> {
  const res = await fetch("/api/auth/me");
  return parseOrThrow<CurrentUser>(res);
}

/** The facilities the signed-in user may work in, and the active one. */
export async function fetchMyFacilities(): Promise<{ facilities: { id: string; name: string }[]; currentFacilityId: string | null }> {
  return parseOrThrow(await fetch("/api/auth/facility"));
}

/** Moves this user's session to another of their facilities. */
export async function switchFacility(facilityId: string): Promise<void> {
  await parseOrThrow(
    await fetch("/api/auth/facility", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ facilityId }) })
  );
}

/** Set when this browser session has chosen a facility, keyed by session id, so the picker shows once per login. */
export const FACILITY_CHOSEN_KEY = "tm-facility-chosen";

/** Persists the reviewer's own preferences — see PATCH /api/account/preferences. */
export async function updatePreferences(patch: { reviewColumns?: number; scanPages?: number[] | null }): Promise<void> {
  const res = await fetch("/api/account/preferences", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  await parseOrThrow(res);
}

export interface MfaEnrollment {
  factorId: string;
  qrCode: string;
  secret: string;
  uri: string;
}

/** Starts (or restarts) TOTP enrollment — returns a QR code and manual-entry secret. */
export async function enrollMfa(): Promise<MfaEnrollment> {
  const res = await fetch("/api/auth/mfa/enroll", { method: "POST" });
  return parseOrThrow<MfaEnrollment>(res);
}

/** The account's existing verified factor, if any — for the challenge screen. */
export async function fetchMfaFactor(): Promise<{ factorId: string | null }> {
  const res = await fetch("/api/auth/mfa/enroll");
  return parseOrThrow<{ factorId: string | null }>(res);
}

/** Checks a 6-digit code. Used for both completing enrollment and a daily challenge. */
export async function verifyMfa(factorId: string, code: string): Promise<void> {
  const res = await fetch("/api/auth/mfa/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ factorId, code }),
  });
  await parseOrThrow(res);
}

/** Self-service "I lost my authenticator" — only succeeds on a recovery-link session. */
export async function resetMfa(): Promise<void> {
  const res = await fetch("/api/auth/mfa/reset", { method: "POST" });
  await parseOrThrow(res);
}

/**
 * The list's page-image prefetches run under this signal so sign-out can
 * abort them: window.stop() below does not reliably cancel script fetches,
 * and with the browser's six connections per host busy on them the sign-out
 * request waited its turn — measured at 15s.
 */
const prefetchController = new AbortController();
export const prefetchSignal = (): AbortSignal => prefetchController.signal;
/** Stays aborted: a page that is signing out never prefetches again, and a queued prefetch started after this rejects at once. */
export function abortPrefetches(): void {
  prefetchController.abort();
}

/** Where the sign-out click time is kept for the login page to report the total (sessionStorage survives the navigation). */
export const SIGNOUT_CLICKED_AT = "tm.signoutClickedAt";

export async function signOut(opts: { reason?: "idle" } = {}): Promise<void> {
  // Timed in the browser console (and the total on the login page) so a slow
  // sign-out can be pinned to a step.
  signingOut = true;
  const clickedAt = Date.now();
  try { sessionStorage.setItem(SIGNOUT_CLICKED_AT, String(clickedAt)); } catch { /* private mode etc. */ }
  console.log("[signout] clicked — submitting");
  // The Deep scan preference is per browser, not per person (see
  // IntakePanel.tsx's DEEP_KEY) — the next reviewer at this workstation
  // should start from the default.
  try { localStorage.removeItem("tm.deepScan"); } catch { /* private mode etc. */ }
  // A form POST — a top-level NAVIGATION, not a fetch. The browser allows six
  // connections per host, and a fetch here queued behind the page's own loads
  // (page images, polls): "Sign out" did nothing until a tab switch or a
  // second click freed one. Navigating away cancels every one of those loads
  // itself, so nothing is ahead of this request. The route answers with a
  // redirect to /login.
  abortPrefetches();
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/auth/signout";
  if (opts.reason) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = "reason";
    input.value = opts.reason;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}

/** Re-runs both engines on a requisition whose extraction failed. */
export async function retryRequisition(id: string): Promise<void> {
  const res = await fetch(`/api/requisitions/${id}/retry`, { method: "POST" });
  await parseOrThrow(res);
}

/** Edit and resend: puts an approved order the lab did not accept back into review. */
export async function reopenRequisition(id: string): Promise<{ requisition: Requisition }> {
  return parseOrThrow(await fetch(`/api/requisitions/${id}/reopen`, { method: "POST" }));
}

/** Clears the facility's queue. */
export async function deleteAllRequisitions(): Promise<{ deleted: number }> {
  const res = await fetch("/api/requisitions", { method: "DELETE" });
  return parseOrThrow<{ deleted: number }>(res);
}

export async function fetchRequisition(id: string, opts: { background?: boolean } = {}): Promise<Requisition> {
  const res = await fetch(`/api/requisitions/${id}`, opts.background ? { headers: BACKGROUND } : undefined);
  const body = await parseOrThrow<{ requisition: Requisition }>(res);
  return body.requisition;
}

export interface PendingSplit {
  uploadId: string;
  filename: string;
  /** True while the split-detection OCR pass is still running. */
  analyzing: boolean;
  totalRequisitions: number;
  ranges: Array<{ from: number; to: number }>;
  /** Detection found no boundaries; the whole file is held as one and the user must be asked. */
  detectionFailed?: boolean;
  /**
   * Client-side only: when THIS browser first saw the upload, stamped by
   * CaptureApp's poll. The server does not record when analysis began, and
   * the tray's elapsed counter needs a start it can render purely.
   */
  firstSeenAt?: number;
}

/** Abandons a held upload — nothing is run and the file is dropped. */
export async function cancelPendingUpload(uploadId: string): Promise<void> {
  const res = await fetch("/api/uploads/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uploadId, cancel: true }),
  });
  await parseOrThrow(res);
}


/**
 * Returns as soon as the upload is accepted, not when extraction is done —
 * one PDF may split into several requisitions, and working out how many is
 * itself an OCR round-trip. Each appears in the queue as it's created, via
 * the list poll.
 */
/**
 * Resolves as soon as the file is accepted. Detection runs server-side after
 * this returns, so a multi-requisition PDF surfaces via the queue poll rather
 * than here.
 */
export async function uploadRequisition(
  files: File[],
  opts: { deep: boolean } = { deep: false }
): Promise<{ uploadId: string }> {
  const formData = new FormData();
  // Several images are combined server-side into ONE requisition; a PDF is
  // always sent alone.
  for (const file of files) formData.append("file", file);
  // The "Deep scan" switch, per upload. Always sent explicitly so the server's
  // env default never silently overrides what the user set.
  formData.append("deep", opts.deep ? "1" : "0");
  const res = await fetch("/api/requisitions", { method: "POST", body: formData });
  const body = await parseOrThrow<{ accepted: boolean; uploadId: string }>(res);
  return { uploadId: body.uploadId };
}

/**
 * Returns the server's own confirmed field — the caller (ReviewView.tsx's
 * optimistic resolve) needs the REAL resolution (its true id and timestamp)
 * to reconcile the synthetic one it already applied locally before this
 * call was even made.
 *
 * `override` is the reviewer's second Enter on a value the validators reject:
 * without it the route answers 400 `invalid_value` (see fields/[fieldId]).
 */
export async function resolveField(
  requisitionId: string,
  fieldId: string,
  resolvedValue: string | boolean | null,
  source: ResolvedSource,
  override = false
): Promise<RequisitionField> {
  const res = await fetch(`/api/requisitions/${requisitionId}/fields/${fieldId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(override ? { resolvedValue, source, override: true } : { resolvedValue, source }),
  });
  const body = await parseOrThrow<{ field: RequisitionField }>(res);
  return body.field;
}

/** Which compendium panel an ordered test goes out under (the review screen's panel dropdown). */
export async function setTestPanel(requisitionId: string, fieldId: string, panel: string | null): Promise<RequisitionField> {
  const res = await fetch(`/api/requisitions/${requisitionId}/fields/${fieldId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ panel }),
  });
  return (await parseOrThrow<{ field: RequisitionField }>(res)).field;
}

/**
 * Adds a test or diagnosis row the extractor missed.
 *
 * Only the variable-length sections accept one — the server enforces that; a
 * requisition has exactly one date of birth and no button should imply otherwise.
 *
 * Returns the new row so the caller can select it once the refresh lands.
 */
export async function addRequisitionField(
  requisitionId: string,
  section: "Diagnosis Codes" | "Tests Ordered" | "Medications" | "Allergies",
  value: string
): Promise<RequisitionField> {
  const res = await fetch(`/api/requisitions/${requisitionId}/fields`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ section, value }),
  });
  const body = await parseOrThrow<{ field: RequisitionField }>(res);
  return body.field;
}

/**
 * Approve, which also hands the order to the lab.
 *
 * One request, because it is one button. The transmission happens server-side
 * inside the approve route — the browser never sees the lab's endpoint or holds
 * its credentials — and the record is approved whether or not it reached the lab,
 * so the returned `submission` is what says which of those happened.
 */
export async function approveRequisition(id: string): Promise<{
  requisition: Requisition;
  /** `url` is absent: the route strips the lab's endpoint before responding. Null when the facility does not send to createorder. */
  submission: Omit<CreateOrderSubmission, "url"> | null;
  /** The CE order API's attempt; null when the facility does not send to CE. */
  ce: Omit<CreateOrderSubmission, "url"> | null;
  transmissionEnabled: boolean;
  configured: boolean;
}> {
  const res = await fetch(`/api/requisitions/${id}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  return parseOrThrow(res);
}

/**
 * Hands an approved requisition to the lab — via OUR OWN route, never the lab.
 *
 * This is the only shape this can take. The lab's endpoint sits behind HTTP Basic
 * auth, so calling it from here would mean shipping the lab's username and
 * password to every browser that loads the app; and the payload would then be
 * whatever the browser chose to send rather than what the reviewer approved.
 * Both are settled by keeping the credentials, the payload builder and the
 * request on the server: see api/requisitions/[id]/submit and
 * lib/createOrderClient.ts.
 *
 * Returns the outcome rather than throwing on a refusal, because a lab that
 * answers "no" is a result the reviewer has to see — not a broken request. The
 * route only errors for things that are ours: an unapproved record, an
 * already-sent one, or a missing configuration.
 */
export async function submitRequisitionToLab(
  id: string,
  options: { resubmit?: boolean; api?: "createorder" | "ce" } = {}
): Promise<{
  requisition: Requisition;
  // `url` is absent: the route strips the lab's endpoint before it leaves the
  // server. See lib/clientSafeRequisition.ts.
  submission: Omit<CreateOrderSubmission, "url">;
  transmissionEnabled: boolean;
  /** Whether the endpoint and credentials are configured. Never which ones aren't. */
  configured: boolean;
  createOrderMissing: string[];
}> {
  const params = new URLSearchParams();
  if (options.resubmit) params.set("resubmit", "1");
  if (options.api) params.set("api", options.api);
  const query = params.size ? `?${params}` : "";
  const res = await fetch(`/api/requisitions/${id}/submit${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  return parseOrThrow(res);
}

// ---------------------------------------------------------------------------
// Admin panel
// ---------------------------------------------------------------------------

export interface AdminUser {
  id: string;
  email: string;
  role: AppRole;
  facilityId: string | null;
  facilityName: string | null;
  /** Facilities they may switch between (migration 0054), the active one included. */
  facilityCount: number;
  active: boolean;
  invitedAt: string | null;
  acceptedAt: string | null;
  lastSeenAt: string | null;
  mfaEnrolled: boolean;
}

export interface AdminFacility {
  id: string;
  name: string;
  code: string;
  active: boolean;
  labConfig: FacilityConfig;
  createdAt: string;
  updatedAt: string;
  /** Only present from fetchAdminFacilities() (the list), not the single-facility fetch/create/update calls. */
  stats?: { todayIntake: number; exceptionRate: number | null };
}

export interface FacilityBreakdownRow {
  facilityId: string;
  facilityName: string;
  total: number;
  needsAttention: number;
  todayIntake: number;
  exceptionRate: number | null;
}

export interface AdminOverview {
  scope: { facilityId: string | null; facilityName: string | null };
  queueByStatus: Record<string, number>;
  people: { active: number; pendingInvites: number; deactivated: number };
  facilities?: { total: number; active: number };
  /** `days` entries, oldest first, zero-filled. See lib/adminStats.ts for how it's built. */
  intakeTrend: { date: string; count: number }[];
  /** The one stat with an honest period-over-period delta. See lib/adminStats.ts. */
  intakeDelta: { current: number; previous: number; pctChange: number | null };
  /** Of the open queue only (auto+review+exception) — see lib/adminStats.ts for why. */
  autoVerified: { rate: number | null; auto: number; openQueue: number };
  /** Real lab-transmission attempts only — excludes dry_run/not_configured. See lib/adminStats.ts. */
  dispatchSuccess: { rate: number | null; succeeded: number; attempted: number };
  /** Only present for a system-wide (super_admin) view. */
  facilityBreakdown?: FacilityBreakdownRow[];
}

/** `facilityId` is honoured only for a super_admin; omitted, they see everything. `days` must be 7, 14 or 30 — anything else is ignored server-side and falls back to 7. */
export async function fetchAdminOverview(facilityId?: string, days?: 7 | 14 | 30): Promise<AdminOverview> {
  const params = new URLSearchParams();
  if (facilityId) params.set("facilityId", facilityId);
  if (days) params.set("days", String(days));
  const query = params.toString();
  const res = await fetch(`/api/admin/overview${query ? `?${query}` : ""}`);
  return parseOrThrow(res);
}

export async function fetchAdminUsers(
  facilityId?: string
): Promise<{ users: AdminUser[]; canAssign: AppRole[] }> {
  const query = facilityId ? `?facilityId=${encodeURIComponent(facilityId)}` : "";
  const res = await fetch(`/api/admin/users${query}`);
  return parseOrThrow(res);
}

export async function inviteAdminUser(input: {
  email: string;
  role: AppRole;
  facilityId?: string;
}): Promise<{ user: AdminUser }> {
  const res = await fetch("/api/admin/users/invite", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return parseOrThrow(res);
}

export async function resendAdminInvite(userId: string): Promise<void> {
  const res = await fetch(`/api/admin/users/${userId}/resend`, { method: "POST" });
  await parseOrThrow(res);
}

export async function revokeAdminInvite(userId: string): Promise<void> {
  const res = await fetch(`/api/admin/users/${userId}/revoke`, { method: "POST" });
  await parseOrThrow(res);
}

/** Strips a user's TOTP factor — for someone who lost their authenticator and can't self-serve via a recovery email. */
export async function resetAdminUserMfa(userId: string): Promise<void> {
  const res = await fetch(`/api/admin/users/${userId}/reset-mfa`, { method: "POST" });
  await parseOrThrow(res);
}

/**
 * `facilityId` is required by the server only when moving an account that has
 * no facility (a TrueMed admin) into a facility role — see PATCH /api/admin/users/[id].
 */
export async function setAdminUserRole(userId: string, role: AppRole, facilityId?: string): Promise<{ user: AdminUser }> {
  const res = await fetch(`/api/admin/users/${userId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(facilityId ? { role, facilityId } : { role }),
  });
  return parseOrThrow(res);
}

export async function fetchUserFacilities(userId: string): Promise<{ facilityIds: string[] }> {
  return parseOrThrow(await fetch(`/api/admin/users/${userId}/facilities`));
}

export async function setUserFacilities(userId: string, facilityIds: string[]): Promise<{ facilityIds: string[] }> {
  return parseOrThrow(
    await fetch(`/api/admin/users/${userId}/facilities`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ facilityIds }) })
  );
}

export async function setAdminUserActive(userId: string, active: boolean): Promise<{ user: AdminUser }> {
  const res = await fetch(`/api/admin/users/${userId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ active }),
  });
  return parseOrThrow(res);
}

export async function fetchAdminFacilities(): Promise<{ facilities: AdminFacility[] }> {
  const res = await fetch("/api/admin/facilities");
  return parseOrThrow(res);
}

export async function createAdminFacility(input: { name: string; code: string }): Promise<{ facility: AdminFacility }> {
  const res = await fetch("/api/admin/facilities", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return parseOrThrow(res);
}

export async function fetchAdminFacility(id: string): Promise<{ facility: AdminFacility }> {
  const res = await fetch(`/api/admin/facilities/${id}`);
  return parseOrThrow(res);
}

export async function updateAdminFacility(
  id: string,
  patch: { name?: string; active?: boolean; labConfig?: Partial<FacilityConfig> }
): Promise<{ facility: AdminFacility }> {
  const res = await fetch(`/api/admin/facilities/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return parseOrThrow(res);
}

export interface AuditLogEntry {
  id: string;
  at: string;
  /** The actor's id — for "all activity by this person". Null for anonymous rows (a failed sign-in). */
  userId: string | null;
  userEmail: string | null;
  action: AccessAction;
  requisitionNumber: string | null;
  targetEmail: string | null;
  facilityId: string | null;
  /** Null for rows written before real session tracking shipped. */
  sessionId: string | null;
  /** Null for rows written before IP/user-agent capture shipped, or when neither header was present. */
  ipAddress: string | null;
  userAgent: string | null;
  /** The record's state when it was touched — counts only. Null for rows predating it, and for actions with no requisition. */
  details: AccessDetails | null;
  /** The actor's role AT THE TIME, not looked up live. Null for rows before actor-role capture shipped, and for actor-only events with no profile yet. */
  actorRole: string | null;
  /** Ties this row to a bulk operation. Null outside a batch. */
  batchId: string | null;
  /** Whether it worked. Rows written before the revamp read "success". */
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

export type AuditOutcomeFilter = "problems" | "success" | "failed" | "denied";

/** One entry and the actions around it in the same session, for the detail page. */
export async function fetchAuditEntry(id: string, facilityId?: string): Promise<{ entry: AuditLogEntry; timeline: AuditLogEntry[] }> {
  const res = await fetch(`/api/admin/audit-log/${id}${facilityId ? `?facilityId=${encodeURIComponent(facilityId)}` : ""}`);
  return parseOrThrow(res);
}

/** `facilityId` is honoured only for a super_admin; the rest all narrow the same view. `from`/`to` are "YYYY-MM-DD", inclusive on both ends. */
export async function fetchAuditLog(opts: {
  facilityId?: string;
  action?: AccessAction;
  userId?: string;
  sessionId?: string;
  requisitionNumber?: string;
  from?: string;
  to?: string;
  outcome?: AuditOutcomeFilter;
  source?: "server" | "client";
  cursor?: string;
} = {}): Promise<{ entries: AuditLogEntry[]; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (opts.facilityId) params.set("facilityId", opts.facilityId);
  if (opts.action) params.set("action", opts.action);
  if (opts.userId) params.set("userId", opts.userId);
  if (opts.sessionId) params.set("sessionId", opts.sessionId);
  if (opts.requisitionNumber) params.set("requisitionNumber", opts.requisitionNumber);
  if (opts.from) params.set("from", opts.from);
  if (opts.to) params.set("to", opts.to);
  if (opts.outcome) params.set("outcome", opts.outcome);
  if (opts.source) params.set("source", opts.source);
  if (opts.cursor) params.set("cursor", opts.cursor);
  const query = params.toString();
  const res = await fetch(`/api/admin/audit-log${query ? `?${query}` : ""}`);
  return parseOrThrow(res);
}

/**
 * Downloads the current filter as a CSV and triggers a save — fetch+blob
 * rather than a bare `<a href>` navigation, so the X-Audit-Export-Truncated
 * response header can be read before handing the file to the browser.
 * Same filters as fetchAuditLog, no cursor (this is unpaginated).
 */
export async function downloadAuditLogCsv(opts: {
  facilityId?: string;
  action?: AccessAction;
  userId?: string;
  sessionId?: string;
  requisitionNumber?: string;
  from?: string;
  to?: string;
  outcome?: AuditOutcomeFilter;
  source?: "server" | "client";
} = {}): Promise<{ truncated: boolean }> {
  const params = new URLSearchParams();
  if (opts.facilityId) params.set("facilityId", opts.facilityId);
  if (opts.action) params.set("action", opts.action);
  if (opts.userId) params.set("userId", opts.userId);
  if (opts.sessionId) params.set("sessionId", opts.sessionId);
  if (opts.requisitionNumber) params.set("requisitionNumber", opts.requisitionNumber);
  if (opts.from) params.set("from", opts.from);
  if (opts.to) params.set("to", opts.to);
  if (opts.outcome) params.set("outcome", opts.outcome);
  if (opts.source) params.set("source", opts.source);
  const query = params.toString();

  const res = await fetch(`/api/admin/audit-log/export${query ? `?${query}` : ""}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error || `Request failed: ${res.status}`);
  }

  const truncated = res.headers.get("X-Audit-Export-Truncated") === "true";
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "audit-log.csv";

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);

  return { truncated };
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

/** Same filter/scoping conventions as fetchAuditLog(). */
export async function fetchAuditSessions(opts: {
  facilityId?: string;
  userId?: string;
  from?: string;
  to?: string;
  cursor?: string;
} = {}): Promise<{ sessions: AuditSession[]; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (opts.facilityId) params.set("facilityId", opts.facilityId);
  if (opts.userId) params.set("userId", opts.userId);
  if (opts.from) params.set("from", opts.from);
  if (opts.to) params.set("to", opts.to);
  if (opts.cursor) params.set("cursor", opts.cursor);
  const query = params.toString();
  const res = await fetch(`/api/admin/audit-log/sessions${query ? `?${query}` : ""}`);
  return parseOrThrow(res);
}

// ---- Lab compendium (lib/compendium.ts) ------------------------------------

export interface PerformingLab { id: string; name: string; api: "createorder" | "ce"; entryCount: number }

/** The reviewer's picker: the requisition's facility's panels and tests matching `q`. */
export async function searchCompendium(requisitionId: string, q: string, domain: "tests" | "icd10" = "tests"): Promise<CompendiumItem[]> {
  const res = await fetch(`/api/requisitions/${requisitionId}/compendium?q=${encodeURIComponent(q)}&domain=${domain}`);
  return (await parseOrThrow<{ items: CompendiumItem[] }>(res)).items;
}

/** What one Tests Ordered value matches in the facility's compendium (server-side matchValue), or null. */
export async function matchCompendiumTest(requisitionId: string, value: string): Promise<{ match: CompendiumItem | null; noCompendium: boolean }> {
  // Background: run for every test row when a record opens, not by a person.
  const res = await fetch(`/api/requisitions/${requisitionId}/compendium?match=${encodeURIComponent(value)}`, { headers: BACKGROUND });
  const body = await parseOrThrow<{ match: CompendiumItem | null; noCompendium?: boolean }>(res);
  return { match: body.match, noCompendium: body.noCompendium === true };
}

export async function fetchLabs(): Promise<PerformingLab[]> {
  const res = await fetch("/api/admin/compendium");
  return (await parseOrThrow<{ labs: PerformingLab[] }>(res)).labs;
}

/** Uploads the lab's spreadsheet; every performing lab named in it is replaced. */
export async function uploadCompendium(file: File, api: "createorder" | "ce"): Promise<{ labs: { name: string; entries: number }[]; skipped: number }> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("api", api);
  const res = await fetch("/api/admin/compendium", { method: "POST", body: formData });
  return parseOrThrow(res);
}

export async function deleteLab(id: string): Promise<void> {
  await parseOrThrow(await fetch(`/api/admin/compendium?id=${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function fetchFacilityLabs(facilityId: string): Promise<string[]> {
  const res = await fetch(`/api/admin/facilities/${facilityId}/labs`);
  return (await parseOrThrow<{ labIds: string[] }>(res)).labIds;
}

/** Array order is preference order when a name exists at more than one lab. */
export async function saveFacilityLabs(facilityId: string, labIds: string[]): Promise<void> {
  const res = await fetch(`/api/admin/facilities/${facilityId}/labs`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ labIds }),
  });
  await parseOrThrow(res);
}

/** ICD-10-CM list (super_admin): how many codes are loaded. */
export async function fetchIcd10Count(): Promise<number> {
  const res = await fetch("/api/admin/icd10");
  return (await parseOrThrow<{ codes: number }>(res)).codes;
}

/** Replaces the ICD-10-CM list with CMS's icd10cm_codes_YYYY.txt. */
export async function uploadIcd10(file: File): Promise<{ codes: number }> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch("/api/admin/icd10", { method: "POST", body: formData });
  return parseOrThrow(res);
}

// ---- Reducto usage (admin → Usage; lib/usage.ts) ---------------------------

export interface UsageRequisition {
  requisitionId: string;
  requisitionNumber: string | null;
  facilityId: string | null;
  userEmail: string | null;
  at: string;
  /** Pages read for this order: its extraction plus any retries. */
  pages: number | null;
  splitShare: number;
  extract: number;
  retry: number;
  retries: number;
  deep: boolean;
  total: number;
}

export interface UsageReport {
  from: string;
  to: string;
  totals: {
    credits: number; requisitions: number; perRequisition: number; split: number; extract: number; retry: number; deep: number; unknownCalls: number; unattributed: number;
    pages: number; splitPages: number; extractPages: number; retryPages: number; pagesPerRequisition: number; creditsPerPage: number;
  };
  byDay: { day: string; credits: number; pages: number }[];
  byFacility: { facilityId: string | null; credits: number; pages: number; requisitions: number; perRequisition: number }[];
  byUser: { userId: string | null; userEmail: string | null; facilityId: string | null; credits: number; pages: number; uploads: number; retries: number }[];
  byRequisition: UsageRequisition[];
}

export interface UsageQuery {
  from?: string;
  to?: string;
  facilityId?: string;
  userId?: string;
}

function usageParams(q: UsageQuery): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

export async function fetchUsage(q: UsageQuery = {}): Promise<UsageReport> {
  return parseOrThrow(await fetch(`/api/admin/usage${usageParams(q)}`));
}

/** Downloads the period's ledger — one row per billed Reducto call — as a CSV. */
export async function downloadUsageCsv(q: UsageQuery = {}): Promise<void> {
  const res = await fetch(`/api/admin/usage/export${usageParams(q)}`);
  if (!res.ok) await parseOrThrow(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = `reducto-usage-${q.from ?? "last-30-days"}${q.to ? `-to-${q.to}` : ""}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
