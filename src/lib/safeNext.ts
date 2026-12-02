// Where a post-auth redirect is allowed to go. Pure — no server-only import,
// so both a client component (login/page.tsx) and a server route
// (auth/confirm/route.ts) can share the exact same rule.
//
// `next` is attacker-influenceable: it rides in a URL a link can set
// ("/login?next=..."). Handing it straight to a redirect is an open redirect —
// "//evil.com" is a protocol-relative URL, not a path, and browsers resolve it
// off-site. An emailed or shared link whose destination someone else chooses,
// wearing this app's own domain in the address bar up to the moment it
// redirects, is a phishing primitive.

/** A same-origin path, or "/" if `raw` is missing or tries to leave the site. */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/")) return "/";
  // "//x" and "/\x" both parse as protocol-relative off-site targets in a
  // browser despite starting with a slash.
  if (raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  return raw;
}
