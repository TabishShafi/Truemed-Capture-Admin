// Who may do what to whom.
//
// Pure, and deliberately free of `server-only`: the API routes enforce these
// rules, the admin screen uses the same functions to decide which controls to
// render, and scripts/check-admin-roles.ts asserts them without a database. One
// implementation for all three, because a UI that computes permissions
// separately from the route eventually disagrees with it — and the disagreement
// is only ever discovered in the direction that shows someone a button that
// then 403s, or hides one they were entitled to.
//
// Nothing here is a security boundary on its own. The client cannot be trusted
// to run any of it; the routes call the same functions server-side, against the
// database's idea of the actor and the target rather than the request body's.

/**
 * super_admin    — TrueMed staff. Spans every facility, creates them, seeds the
 *                  first administrator. Cross-facility access to patient
 *                  records is intentional and logged as cross_facility_view.
 * facility_admin — Manages people within their OWN facility. Cannot see or
 *                  touch another facility, and cannot mint a super_admin.
 * reviewer       — Works the queue. No administrative surface at all.
 */
export type AppRole = "super_admin" | "facility_user";

/**
 * Who may sign in to the admin app. The one place to change if a facility
 * administrator role comes back (it was folded into facility_user by 0045);
 * the admin API routes would then need their own facility-scoped checks.
 */
export function canUseAdmin(role: AppRole): boolean {
  return role === "super_admin";
}

export const APP_ROLES: readonly AppRole[] = ["super_admin", "facility_user"];

export function isAppRole(value: unknown): value is AppRole {
  return typeof value === "string" && (APP_ROLES as readonly string[]).includes(value);
}

/**
 * How a role is named to a person.
 *
 * "TrueMed admin" rather than "super admin": to a facility administrator
 * reading a user list, the useful fact is which organisation the account
 * belongs to, not where it sits in a privilege lattice.
 */
export const ROLE_LABEL: Record<AppRole, string> = {
  super_admin: "TrueMed admin",
  facility_user: "Facility user",
};

/**
 * Which roles each role may hand out.
 *
 * A facility user hands out nothing: every account is created and changed by
 * TrueMed staff, so no sequence of calls available at a facility escalates
 * anyone.
 */
export const ASSIGNABLE_BY: Record<AppRole, readonly AppRole[]> = {
  super_admin: ["super_admin", "facility_user"],
  facility_user: [],
};

export function canAssignRole(actor: AppRole, target: AppRole): boolean {
  return ASSIGNABLE_BY[actor].includes(target);
}

export interface ActorLike {
  id: string;
  role: AppRole;
  facilityId: string | null;
}

export interface TargetLike {
  id: string;
  role: AppRole;
  facilityId: string | null;
  /** null while an invite is still pending. Absent is treated as accepted. */
  acceptedAt?: string | null;
}

/** whyCannotAct's answer for a peer administrator — routes audit this one. */
export const PEER_ADMIN_DENIED = "Another TrueMed administrator's account cannot be changed here.";

/**
 * Why `actor` may not modify `target`, or null if they may.
 *
 * Returns the reason rather than a boolean so the same call can fill a
 * disabled button's title= and a route's { error }. A disabled control that
 * says why is the difference between "this app is broken" and "that is not
 * mine to change".
 */
export function whyCannotAct(actor: ActorLike, target: TargetLike): string | null {
  // Only TrueMed staff administer accounts.
  if (actor.role !== "super_admin") {
    return "You do not have administrator access.";
  }
  // Nobody edits their own role or status, a super_admin included. Combined
  // with ASSIGNABLE_BY this makes self-escalation impossible twice over, and
  // it removes the only way to accidentally lock yourself out.
  if (actor.id === target.id) {
    return "You cannot change your own account — ask another administrator.";
  }
  // One administrator cannot deactivate, demote or strip the second factor
  // from another: a single compromised admin account could otherwise remove
  // every other administrator. An invite nobody has accepted yet is not an
  // administrator, so it can still be resent or revoked.
  // shortcut: there is no in-app way to offboard an administrator (use
  // scripts/delete-user.ts); add a two-person approval flow if that gets common.
  if (target.role === "super_admin" && target.acceptedAt !== null) {
    return PEER_ADMIN_DENIED;
  }
  return null;
}

/**
 * Whether removing this account's powers would leave nobody able to administer
 * the system.
 *
 * A deactivated super_admin is not a spare — they cannot sign in to promote
 * anyone. Without this check the last TrueMed administrator can demote
 * themselves and the only route back in is a database console.
 */
export function isLastActiveSuperAdmin(
  targetId: string,
  everyone: readonly { id: string; role: AppRole; active: boolean }[]
): boolean {
  const activeSupers = everyone.filter((u) => u.role === "super_admin" && u.active);
  return activeSupers.length === 1 && activeSupers[0]?.id === targetId;
}

/**
 * The facility an actor's request should be scoped to, or the reason it cannot
 * be. Returned as a discriminated result rather than throwing, so a route can
 * turn it into a Response without a try/catch around every handler.
 *
 * A super_admin must name the facility explicitly. Defaulting them to "all"
 * would make every facility-scoped endpoint silently system-wide the moment a
 * query parameter was forgotten.
 */
export type FacilityScope =
  | { ok: true; facilityId: string }
  | { ok: false; status: 400 | 403 | 404; error: string };

export function scopeFacility(actor: ActorLike, requested: string | null): FacilityScope {
  if (actor.role === "super_admin") {
    if (!requested) {
      return { ok: false, status: 400, error: "facilityId is required" };
    }
    return { ok: true, facilityId: requested };
  }

  if (!actor.facilityId) {
    return { ok: false, status: 403, error: "Your account is not attached to a facility" };
  }

  if (requested && requested !== actor.facilityId) {
    return { ok: false, status: 404, error: "Not found" };
  }

  return { ok: true, facilityId: actor.facilityId };
}
