// Reader-facing words for the audit log — shared by the list (AuditLogPanel)
// and the detail page (AuditEntryPage). lib/accessLog.ts and
// lib/auditEvents.ts are the source of truth for which actions and events
// exist; this file only names them.

import type { AccessAction, AccessDetails } from "@/lib/accessLog";
import type { AuditLogEntry } from "@/lib/apiClient";
import { UI_EVENTS } from "@/lib/auditEvents";
import { CANONICAL_FIELD_BY_ID } from "../review/fieldPresentation";
import type { BadgeTone } from "./shared";

export const ACTION_LABEL: Record<AccessAction, string> = {
  sign_in: "Signed in",
  sign_out: "Signed out",
  enroll_mfa: "Enrolled two-factor",
  reset_mfa: "Reset two-factor",
  upload: "Uploaded document",
  view: "Viewed requisition",
  view_document: "Viewed document",
  resolve_field: "Corrected a field",
  approve: "Approved",
  retry: "Retried extraction",
  delete: "Deleted requisition",
  list: "Viewed queue",
  add_field: "Added a field",
  submit_order: "Submitted to lab",
  cross_facility_view: "Cross-facility view",
  invite_user: "Invited user",
  resend_invite: "Resent invite",
  revoke_invite: "Revoked invite",
  accept_invite: "Accepted invite",
  change_role: "Changed role",
  switch_facility: "Switched facility",
  set_user_facilities: "Changed user's facilities",
  deactivate_user: "Deactivated user",
  reactivate_user: "Reactivated user",
  password_reset_request: "Requested password reset",
  password_changed: "Changed password",
  create_facility: "Created facility",
  update_facility: "Updated facility",
  import_compendium: "Imported lab compendium",
  delete_compendium_lab: "Deleted lab compendium",
  set_facility_labs: "Changed performing labs",
  import_icd10: "Imported ICD-10 codes",
  sign_in_failed: "Failed sign-in",
  permission_denied: "Permission denied",
  export_audit_log: "Exported audit log",
  retention_purge: "Deleted stored files (retention)",
  request: "Request",
  ui_event: "Browser action",
};

/**
 * Grouped for the action filter. Left out on purpose, because a filter beside
 * it already finds them: "ui_event" (Source: Browser actions),
 * "permission_denied" (Result: Denied), and "request", the generic row for a
 * request that recorded nothing more specific (All actions shows them).
 */
export const ACTION_GROUPS: { label: string; actions: AccessAction[] }[] = [
  { label: "Session", actions: ["sign_in", "sign_in_failed", "sign_out", "enroll_mfa", "reset_mfa"] },
  { label: "Requisitions", actions: ["upload", "view", "view_document", "list", "resolve_field", "add_field", "approve", "submit_order", "retry", "delete", "retention_purge"] },
  { label: "Accounts", actions: ["invite_user", "resend_invite", "revoke_invite", "accept_invite", "change_role", "set_user_facilities", "switch_facility", "deactivate_user", "reactivate_user", "password_reset_request", "password_changed"] },
  { label: "Facilities", actions: ["create_facility", "update_facility", "import_compendium", "delete_compendium_lab", "set_facility_labs", "import_icd10"] },
  { label: "Security", actions: ["cross_facility_view", "export_audit_log"] },
];

/** The actor's role as recorded at the time. */
export const ROLE_LABEL: Record<string, string> = { super_admin: "TrueMed admin", facility_user: "Facility user", facility_admin: "Facility admin (retired)", reviewer: "Reviewer (retired)" };

export const DENIAL_REASON_LABEL: Record<NonNullable<AccessDetails["reason"]>, string> = {
  role_too_low: "Role did not permit this",
  cross_facility_admin_action: "Targeted an account in another facility",
  peer_admin_action: "Tried to change another TrueMed administrator",
  cross_facility_requisition_probe: "Requested a requisition in another facility",
  no_facility_access: "No facility access",
  mfa_reset_refused: "Self-service two-factor reset refused",
  locked: "Sign-in locked after repeated failures",
  no_profile: "Signed in with no account set up",
  inactive: "Signed in to a deactivated account",
  facility_inactive: "Signed in to a deactivated facility",
};

/**
 * What a generic "request" row did, by method and route. Only routes that
 * record nothing more specific produce these; the rest fall back to the
 * method and route themselves.
 */
const ROUTE_LABEL: Record<string, string> = {
  "GET /api/auth/me": "Loaded their account",
  "GET /api/auth/mfa/enroll": "Opened two-factor setup",
  "POST /api/auth/mfa/verify": "Verified two-factor code",
  "POST /api/auth/set-password": "Set password",
  "PATCH /api/account/preferences": "Changed display settings",
  "GET /api/requisitions/[id]/compendium": "Looked up tests / ICD-10 codes",
  "POST /api/uploads/confirm": "Confirmed upload",
  "POST /api/uploads/cancel-all": "Cancelled uploads",
  "GET /api/admin/overview": "Viewed admin overview",
  "GET /api/admin/users": "Viewed users",
  "PATCH /api/admin/users/[id]": "Updated user",
  "GET /api/admin/facilities": "Viewed facilities",
  "GET /api/admin/facilities/[id]": "Viewed facility",
  "GET /api/admin/facilities/[id]/labs": "Viewed facility's labs",
  "GET /api/admin/compendium": "Viewed lab compendium",
  "GET /api/admin/icd10": "Viewed ICD-10 codes",
  "GET /api/admin/audit-log": "Viewed audit log",
  "GET /api/admin/audit-log/[id]": "Viewed audit entry",
  "GET /api/admin/audit-log/sessions": "Viewed audit sessions",
};

export function routeLabel(method: string | null, route: string | null): string {
  if (!method || !route) return "Request";
  return ROUTE_LABEL[`${method} ${route}`] ?? `${method} ${route.replace(/^\/api/, "")}`;
}

/** A schema id becomes the label the review screen shows; a row name stays as it is. */
export const fieldLabel = (name: string) => CANONICAL_FIELD_BY_ID[name]?.label ?? name;

/** "start_verification" → "Start verification"; "add_row:Diagnosis Codes" → "Add row: Diagnosis Codes". */
export function controlLabel(target: string): string {
  const t = target.replace(/_/g, " ").replace(/:/g, ": ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** One line saying what an entry was — the list's Action column and the detail page's title. */
export function describeEntry(e: AuditLogEntry): string {
  if (e.action === "ui_event") {
    const base = (e.event && UI_EVENTS[e.event as keyof typeof UI_EVENTS]) || e.event || "Browser action";
    const ui = e.details?.ui;
    const extra = ui?.field ? fieldLabel(ui.field) : ui?.target ? controlLabel(ui.target) : null;
    return extra ? `${base} · ${extra}` : base;
  }
  if (e.action === "request") return routeLabel(e.method, e.route);
  // What reading the upload cost — the extraction; the split share is on the Usage tab.
  if (e.action === "upload" && typeof e.details?.credits === "number") {
    return `${ACTION_LABEL.upload} · ${e.details.credits.toLocaleString(undefined, { maximumFractionDigits: 1 })} credits`;
  }
  return ACTION_LABEL[e.action] ?? e.action;
}

export const OUTCOME_LABEL: Record<AuditLogEntry["outcome"], string> = { success: "Succeeded", failed: "Failed", denied: "Denied" };
export const OUTCOME_TONE: Record<AuditLogEntry["outcome"], BadgeTone> = { success: "success", failed: "danger", denied: "warning" };

export function fmtAbsolute(iso: string): string {
  return new Date(iso).toLocaleString();
}

/** "Sep 17 · 10:42" — the list's Time column. */
export function fmtShort(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

/** "10:42:07" — the timeline, where entries are seconds apart. */
export function fmtClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function fmtRelative(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

/** "Chrome on macOS" from a user-agent string — enough to recognise a device, the full string sits beside it. */
export function deviceLabel(ua: string | null): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : null;
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : null;
  if (!browser && !os) return null;
  return [browser, os].filter(Boolean).join(" on ");
}
