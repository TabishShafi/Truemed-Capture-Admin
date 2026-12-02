/**
 * Tells the browser to purge this origin's HTTP cache and storage (local and
 * session storage, IndexedDB — moved here from the sign-out response, which
 * it slowed the same way). Page images are cached
 * for speed, and they are patient documents — on a shared workstation they
 * must not outlive the session that fetched them.
 *
 * Fetched by the login page as it appears, NOT sent on the sign-out response:
 * Chrome finishes clearing before it hands a Clear-Site-Data response to the
 * page, and clearing a well-used cache took seconds — the reviewer sat on
 * "Signing out…" for all of it. Here nobody waits: the login page is already
 * on screen while the cache empties behind it. Public, since it only ever
 * asks the caller's own browser to forget things.
 */
export function GET() {
  return new Response(null, { status: 204, headers: { "Clear-Site-Data": '"cache", "storage"', "Cache-Control": "no-store" } });
}
