// How an auth session is identified from its cookies. Pure — no imports, for
// the same reason lib/mfaConfig.ts is: src/proxy.ts needs this, and importing
// it from lib/auth.ts would drag `server-only` plus the whole Supabase client
// graph into the proxy's bundle for one string join.
//
// Two callers keep SEPARATE caches keyed by this — lib/auth.ts's
// verifiedSessions and proxy.ts's own verdict cache. That is not an oversight:
// proxy and route handlers are bundled separately in Next 16, so module state
// does not cross between them and a single shared map is not available to
// both. Sharing the KEY derivation is what stops the two drifting.

/**
 * The auth cookie payload, as a single string.
 *
 * The VALUE is part of the key, not just the name: that is what makes these
 * caches safe. A forged or edited cookie produces a different key and so can
 * never hit an entry that a real, already-verified cookie put there, and a
 * browser that has signed out sends no auth cookie at all — an empty key,
 * which every caller treats as "do not cache, do not look up".
 */
export function cookieKey(all: Array<{ name: string; value: string }>): string {
  return all
    .filter((c) => c.name.includes("auth-token"))
    .map((c) => `${c.name}=${c.value}`)
    .join(";");
}
