// TOTP (2FA) operations. Wraps Supabase Auth's own native MFA API —
// enroll/challenge/verify/unenroll/listFactors — never a custom TOTP
// implementation. No secret and no factor record is ever stored in this
// app's own schema; profiles.mfa_enrolled (0023's migration) is a cached
// SUMMARY, not a second copy of the factor itself, kept in sync only at the
// two call sites in this file that write it.
//
// Every function here runs on the CALLER'S OWN session client, never the
// service role — a factor belongs to the person whose session created it,
// and Supabase's MFA API is scoped that way by design; running it under the
// service role would mean these calls operate on whichever session happens
// to be ambient, not necessarily the right one.

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { throttleClear, throttleHit, throttleLocked } from "./loginThrottle";

/** Human-facing label shown inside the authenticator app next to the code. */
const FACTOR_NAME = "TrueMed Capture";

/**
 * Starts (or restarts) TOTP enrollment. Any UNVERIFIED factor on the
 * account is removed first — mirrors a documented fix in the reference app
 * this design was informed by: a retried enrollment otherwise leaves a
 * duplicate unverified factor around, and Supabase then rejects a genuinely
 * correct code because it's being checked against the wrong one. A
 * VERIFIED factor is never touched by this function — only the reset paths
 * below remove one of those.
 */
export async function enrollTotp(client: SupabaseClient, friendlyName = FACTOR_NAME) {
  const { data: existing, error: listError } = await client.auth.mfa.listFactors();
  if (listError) throw new Error(`enrollTotp (listFactors): ${listError.message}`);

  // `all`, not `totp`: listFactors() puts only VERIFIED factors in `totp`,
  // so a cancelled enrollment's unverified factor was never found here and
  // the retry failed with "a factor with the friendly name … already exists".
  for (const factor of existing?.all ?? []) {
    if (factor.factor_type === "totp" && factor.status !== "verified") {
      const { error: unenrollError } = await client.auth.mfa.unenroll({ factorId: factor.id });
      // "Factor not found" means a parallel request already removed it — the
      // outcome wanted either way; anything else is a real failure.
      if (unenrollError && !/not found/i.test(unenrollError.message)) {
        throw new Error(`enrollTotp (unenroll stale factor): ${unenrollError.message}`);
      }
    }
  }

  const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", friendlyName });
  if (error) throw new Error(`enrollTotp: ${error.message}`);
  return data;
}

/**
 * Verifies a 6-digit code against a factor. On success Supabase re-issues
 * the CURRENT session at aal2 in place (no separate "upgrade" call needed)
 * and, per its own documented behaviour, signs out every OTHER session on
 * the account — the right default the first time a factor is verified: it
 * closes out any session an attacker may have been holding open at aal1.
 */
export async function verifyTotp(client: SupabaseClient, factorId: string, code: string) {
  const { data, error } = await client.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) throw new Error(error.message);
  return data;
}

export async function listVerifiedTotpFactors(client: SupabaseClient) {
  const { data, error } = await client.auth.mfa.listFactors();
  if (error) throw new Error(`listVerifiedTotpFactors: ${error.message}`);
  return (data?.totp ?? []).filter((f) => f.status === "verified");
}

export async function unenrollFactor(client: SupabaseClient, factorId: string): Promise<void> {
  const { error } = await client.auth.mfa.unenroll({ factorId });
  if (error) throw new Error(`unenrollFactor: ${error.message}`);
}

/**
 * The ONLY two places allowed to write profiles.mfa_enrolled: enrollment
 * verify success (true) and a factor being stripped, self-service or
 * admin-assisted (false). Service role — this column is administrative
 * state, not something RLS needs to gate a user's own read of.
 */
export async function setMfaEnrolled(userId: string, enrolled: boolean): Promise<void> {
  const { error } = await supabase().from("profiles").update({ mfa_enrolled: enrolled }).eq("id", userId);
  if (error) throw new Error(`setMfaEnrolled: ${error.message}`);
}

/**
 * Strips every MFA factor from ANOTHER user's account — the admin-assisted
 * path, for someone who lost their authenticator and can't reach the
 * self-service recovery-email flow either. Route handlers may not import
 * the service-role client directly (see @/lib/supabase's restricted-import
 * lint rule), so this lives here rather than inline in the route: it's the
 * one place allowed to reach `supabase().auth.admin.mfa`, same reasoning as
 * setMfaEnrolled() above. Does NOT flip profiles.mfa_enrolled — the caller
 * does that via setMfaEnrolled(), same as the self-service reset route.
 */
export async function adminResetMfa(userId: string): Promise<void> {
  const { data, error: listError } = await supabase().auth.admin.mfa.listFactors({ userId });
  if (listError) throw new Error(`adminResetMfa (listFactors): ${listError.message}`);

  for (const factor of data?.factors ?? []) {
    const { error } = await supabase().auth.admin.mfa.deleteFactor({ id: factor.id, userId });
    if (error) throw new Error(`adminResetMfa (deleteFactor): ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Verify-attempt limiter — keyed on the ACCOUNT being targeted, not the
// caller's IP: an IP-only limiter lets a distributed attacker out-pace the
// per-account ceiling. Stored in Postgres with the sign-in throttle (see
// lib/loginThrottle.ts), so a restart does not clear a lockout.
// ---------------------------------------------------------------------------

const MAX_ATTEMPTS = 5;
const LOCKOUT_S = 5 * 60;
const mfaKey = (userId: string) => `mfa:${userId}`;

export const mfaVerifyLocked = (userId: string) => throttleLocked(mfaKey(userId));

/** Call once per failed verify. Locks the account out once MAX_ATTEMPTS is reached. */
export async function recordMfaVerifyFailure(userId: string): Promise<void> {
  await throttleHit(mfaKey(userId), MAX_ATTEMPTS, LOCKOUT_S, LOCKOUT_S);
}

/** Call on a successful verify — a correct code clears any prior failures. */
export const clearMfaVerifyAttempts = (userId: string) => throttleClear(mfaKey(userId));
