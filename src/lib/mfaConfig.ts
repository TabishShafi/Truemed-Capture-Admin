// Pure env/time reads for the 2FA rollout — no imports, so both lib/auth.ts
// (server-only, pulls in the Supabase clients) and src/proxy.ts (a much
// lighter bundle, running on every request) can use these without proxy
// dragging in auth.ts's whole dependency graph for two booleans.

/**
 * The 2FA rollout switch. Off by default (dev, and any environment that
 * hasn't opted in) so this doesn't lock anyone out by existing. Forced on in
 * production once enrollment is ready to be required — mirrors the reference
 * app's own REQUIRE_AAL2 flag, proven safe there.
 */
export function mfaRequired(): boolean {
  return process.env.MFA_REQUIRED === "1";
}

/**
 * The grace period's actual mechanism: before this date, an account with NO
 * factor enrolled yet is nagged (see SessionUser.mfaEnrolled /
 * mustEnrollMfa on /api/auth/me) but not blocked from anything else. After
 * it, enrollment itself becomes mandatory to do anything at all — same
 * severity as an already-enrolled account skipping its challenge. Unset
 * means "no deadline yet," i.e. still just a nag.
 */
export function mfaEnrollmentDeadlinePassed(): boolean {
  const iso = process.env.MFA_ENROLLMENT_DEADLINE;
  if (!iso) return false;
  const deadline = new Date(iso);
  return !Number.isNaN(deadline.getTime()) && Date.now() >= deadline.getTime();
}
