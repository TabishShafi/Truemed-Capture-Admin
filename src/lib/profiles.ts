// Profile data access. SERVICE ROLE, SERVER ONLY.
//
// profiles has no write policy for `authenticated` at all — see migration
// 0012's comment: a policy letting a signed-in user update their OWN role
// would be a privilege-escalation primitive. So every write here runs under
// the service role by design, not as a shortcut. Callers are the admin routes
// under src/app/api/admin/**, which authorize the action first (via
// requireFacilityAdmin/requireSuperAdmin and the pure predicates in
// lib/roles.ts) and then call these functions to do it — this module trusts
// that the caller already decided the action is allowed. It is not itself a
// security boundary.
//
// eslint.config.mjs blocks importing "@/lib/supabase" from src/app/**
// directly, which is what pushed this module to exist in the first place:
// a route reaching for the raw service-role client was indistinguishable,
// by the linter, from a route bypassing RLS on patient data. This file is the
// one place that reach is legitimate for account data, named so the exception
// is visible rather than silently disabled per call site.

import "server-only";
import { supabase } from "./supabase";
import { invalidateSession } from "./auth";
import type { AppRole } from "./roles";

export interface AdminProfile {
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

interface ProfileRow {
  id: string;
  email: string;
  role: AppRole;
  facility_id: string | null;
  active: boolean;
  invited_at: string | null;
  accepted_at: string | null;
  last_seen_at: string | null;
  mfa_enrolled: boolean;
  facility: { name: string } | { name: string }[] | null;
  user_facilities?: { facility_id: string }[] | null;
}

function toAdminProfile(row: ProfileRow): AdminProfile {
  // PostgREST returns an embedded to-one as an object, but supabase-js has
  // typed it as an array in some versions — normalised rather than cast.
  const facility = Array.isArray(row.facility) ? row.facility[0] : row.facility;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    facilityId: row.facility_id,
    facilityName: facility?.name ?? null,
    facilityCount: new Set([...(row.user_facilities ?? []).map((u) => u.facility_id), ...(row.facility_id ? [row.facility_id] : [])]).size,
    active: row.active,
    invitedAt: row.invited_at,
    acceptedAt: row.accepted_at,
    lastSeenAt: row.last_seen_at,
    mfaEnrolled: row.mfa_enrolled,
  };
}

const PROFILE_SELECT = "id, email, role, facility_id, active, invited_at, accepted_at, last_seen_at, mfa_enrolled, facility:facilities!facility_id(name), user_facilities(facility_id)";

function fail(context: string, error: { message: string } | null): never {
  throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

/**
 * Everyone at a facility, or everyone everywhere for a super_admin.
 *
 * `facilityId: null` is not "no filter by accident" — it is only ever passed
 * by a route that has already confirmed the caller IS a super_admin (via
 * scopeFacility in lib/roles.ts); a facility-scoped caller always supplies
 * their own facilityId.
 */
export async function listProfiles(facilityId: string | null): Promise<AdminProfile[]> {
  let query = supabase().from("profiles").select(PROFILE_SELECT);
  if (facilityId) query = query.eq("facility_id", facilityId);

  const { data, error } = await query.order("invited_at", { ascending: false });
  if (error) fail("listProfiles", error);
  return (data as unknown as ProfileRow[]).map(toAdminProfile);
}

/**
 * By address. An exact match on the lower-cased value (migration 0059 makes
 * every stored address lower case) — NOT ilike, which reads % and _ in the
 * address as wildcards.
 */
export async function findProfileByEmail(email: string): Promise<AdminProfile | undefined> {
  const { data, error } = await supabase().from("profiles").select(PROFILE_SELECT).eq("email", email.toLowerCase()).maybeSingle();
  if (error) fail("findProfileByEmail", error);
  return data ? toAdminProfile(data as unknown as ProfileRow) : undefined;
}

export async function getProfile(id: string): Promise<AdminProfile | undefined> {
  const { data, error } = await supabase()
    .from("profiles")
    .select(PROFILE_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (error) fail("getProfile", error);
  return data ? toAdminProfile(data as unknown as ProfileRow) : undefined;
}

/**
 * Marks an invite accepted. Called once, from /api/auth/set-password, the
 * first time an invited account sets a password.
 *
 * The `.is("accepted_at", null)` guard makes a second call a no-op rather than
 * overwriting the original acceptance time — harmless either way given the
 * caller only invokes this when mustSetPassword was true, but the invariant
 * ("accepted_at is the FIRST time, never rewritten") is cheap to keep true by
 * construction rather than by relying on the one call site behaving.
 */
export async function stampInviteAccepted(userId: string): Promise<void> {
  const { error } = await supabase()
    .from("profiles")
    .update({ accepted_at: new Date().toISOString() })
    .eq("id", userId)
    .is("accepted_at", null);
  if (error) fail("stampInviteAccepted", error);
}

/**
 * Records that someone was seen. Fire-and-forget, same two properties as
 * accessLog's recordAccess: never blocks the request, never throws.
 *
 * Approximate by construction — a lost write costs nothing — and it answers
 * the one question an administrator actually asks about a dormant account:
 * "is anyone using this?"
 */
export function touchLastSeen(userId: string): void {
  void supabase()
    .from("profiles")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", userId)
    .then(({ error }) => {
      if (error) console.error(`[profiles] could not touch last_seen_at for ${userId}: ${error.message}`);
    });
}

export interface InviteInput {
  email: string;
  role: AppRole;
  facilityId: string | null;
  invitedBy: string;
  redirectTo: string;
}

export type InviteResult = { ok: true; profile: AdminProfile } | { ok: false; status: number; error: string };

/**
 * Sends an invite and creates the profile row that makes it visible to an
 * administrator before it is ever accepted.
 *
 * The profile is created NOW, not when the invite is accepted. An invited
 * person is real from the moment the email is sent — an administrator needs
 * to see "invited, awaiting acceptance" in the user list, resend it, or
 * revoke it, none of which is possible if the only record of the invite is an
 * email already sent and forgotten. The cost is a row for an invite nobody
 * accepts; accepted_at staying null is exactly that state, visibly.
 */
export async function createInvite(input: InviteInput): Promise<InviteResult> {
  const admin = supabase();

  // "That address already has an account" is the truth, and inside one
  // facility it is useful. Across facilities it is an oracle: a facility_admin
  // could learn who works at every other lab by inviting addresses. An
  // address that belongs to ANOTHER facility gets the same answer as a mail
  // failure.
  const { data: existing } = await admin
    .from("profiles")
    .select("facility_id")
    .eq("email", input.email.toLowerCase())
    .maybeSingle();
  if (existing && existing.facility_id !== input.facilityId) {
    console.warn(`[invite] refused: address belongs to another facility`);
    return { ok: false, status: 502, error: "Could not send the invitation." };
  }

  const { data, error } = await admin.auth.admin.inviteUserByEmail(input.email, {
    redirectTo: input.redirectTo,
  });

  if (error || !data.user) {
    const alreadyExists = /already|exists|registered/i.test(error?.message ?? "");
    console.warn(`[invite] failed for ${input.email}: ${error?.message}`);
    return {
      ok: false,
      status: alreadyExists ? 409 : 502,
      error: alreadyExists ? "That address already has an account." : "Could not send the invitation.",
    };
  }

  const { error: profileError } = await admin.from("profiles").insert({
    id: data.user.id,
    email: input.email,
    role: input.role,
    facility_id: input.facilityId,
    active: true,
    invited_by: input.invitedBy,
    invited_at: new Date().toISOString(),
    accepted_at: null,
  });

  if (profileError) {
    // The email is already out. Without a profile row the invitee would sign
    // in to a 403 ("account not set up") that no administrator can see or
    // fix, so the auth user is removed instead and the caller is told to
    // retry — a dead link is a strictly better failure than an invisible
    // ghost account.
    await admin.auth.admin.deleteUser(data.user.id);
    console.error(`[invite] rolled back for ${input.email}: ${profileError.message}`);
    return { ok: false, status: 500, error: "Could not create the account." };
  }

  const profile = await getProfile(data.user.id);
  if (!profile) fail("createInvite", { message: "profile vanished immediately after insert" });
  return { ok: true, profile };
}

/**
 * Re-sends an invite that was never accepted.
 *
 * inviteUserByEmail on an address that already has an auth.users row (which
 * this one does, from the original invite) errors — GoTrue treats it as
 * already-registered rather than re-sending. resetPasswordForEmail is the
 * correct call for "this account exists but has never signed in": for
 * someone who never set a password, "set your password" and "reset your
 * password" are the same email.
 */
export async function resendInvite(email: string, redirectTo: string): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase().auth.resetPasswordForEmail(email, { redirectTo });
  if (error) {
    console.warn(`[invite] resend failed for ${email}: ${error.message}`);
    return { ok: false, error: "Could not resend the invitation." };
  }
  return { ok: true };
}

/**
 * Cancels an invite that was never accepted. Deletes the auth user outright —
 * not a deactivation — because nobody has ever used this account, so there is
 * no history to preserve and no name that needs to keep resolving on a
 * clinical record. Callers must confirm accepted_at is still null before
 * calling this; an accepted account is deactivated instead, never deleted.
 */
export async function revokeInvite(userId: string): Promise<void> {
  const { error } = await supabase().auth.admin.deleteUser(userId);
  if (error) fail("revokeInvite", error);
  // The profile is removed by ON DELETE CASCADE from auth.users — see 0012.
}

/**
 * `facilityId` travels with the role when the move crosses the super_admin
 * boundary: a super_admin has no facility, every other role must have one
 * (profiles_facility_required), so demoting one without naming a facility
 * was a constraint violation surfacing as a 500.
 */
export async function setRole(userId: string, role: AppRole, facilityId?: string | null): Promise<AdminProfile> {
  const { error } = await supabase()
    .from("profiles")
    .update({ role, ...(facilityId !== undefined ? { facility_id: facilityId } : {}) })
    .eq("id", userId);
  if (error) fail("setRole", error);
  invalidateSession(userId);
  const profile = await getProfile(userId);
  if (!profile) fail("setRole", { message: "profile vanished after update" });
  return profile;
}

/**
 * Deactivates an account. Three things happen, and all three matter:
 *
 *   1. profiles.active = false — every RLS policy and every fresh
 *      requireFacilityAdmin()/requireSuperAdmin() check denies immediately.
 *   2. A very long ban — Supabase has no "ban forever", so this is the
 *      practical equivalent. Without it, a token issued before deactivation
 *      keeps working at the Auth layer even though loadProfile() would refuse
 *      it on the next request that reaches this app; belt and braces against
 *      a future integration that trusts the token alone.
 *   3. invalidateSession — the 60s in-process cache in lib/auth.ts otherwise
 *      keeps answering "active" for up to a minute after this call returns.
 */
export async function deactivate(userId: string): Promise<AdminProfile> {
  const { error } = await supabase().from("profiles").update({ active: false }).eq("id", userId);
  if (error) fail("deactivate", error);

  const { error: banError } = await supabase().auth.admin.updateUserById(userId, { ban_duration: "876000h" });
  if (banError) {
    // Half-deactivated is the worst state: the admin screen says "deactivated"
    // while the token still refreshes. Rolled back so the screen tells the
    // truth, and thrown so the administrator sees it failed.
    await supabase().from("profiles").update({ active: true }).eq("id", userId);
    fail("deactivate (ban)", banError);
  }

  invalidateSession(userId);
  const profile = await getProfile(userId);
  if (!profile) fail("deactivate", { message: "profile vanished after update" });
  return profile;
}

export async function reactivate(userId: string): Promise<AdminProfile> {
  const { error } = await supabase().from("profiles").update({ active: true }).eq("id", userId);
  if (error) fail("reactivate", error);

  const { error: banError } = await supabase().auth.admin.updateUserById(userId, { ban_duration: "none" });
  if (banError) console.error(`[profiles] could not lift ban on ${userId} after reactivating: ${banError.message}`);

  invalidateSession(userId);
  const profile = await getProfile(userId);
  if (!profile) fail("reactivate", { message: "profile vanished after update" });
  return profile;
}

/**
 * A reviewer's own display preference — unlike everything else in this file,
 * not an admin acting on someone else's account, so there is no AdminProfile
 * to re-fetch and hand back: the caller already knows the value it just set.
 *
 * invalidateSession() still matters here exactly as it does above: without
 * it, currentSession()'s 60s cache would keep serving the OLD column count
 * for up to a minute after the change.
 */
export async function setPreferences(userId: string, patch: { review_columns?: number; scan_pages?: number[] | null }): Promise<void> {
  const { error } = await supabase().from("profiles").update(patch).eq("id", userId);
  if (error) fail("setPreferences", error);
  invalidateSession(userId);
}
