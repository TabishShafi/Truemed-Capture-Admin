// The admin panel, at /admin.
//
// Trivial on purpose, mirroring src/app/page.tsx: the real screen lives in
// AdminApp.tsx. Authorization is NOT enforced here — the proxy only proves
// someone is signed in, and this component render is not a security boundary.
// AdminApp checks the caller's role client-side and sends a non-admin back to
// "/", but that is a courtesy redirect, not the gate: every admin API route
// independently calls requireFacilityAdmin()/requireSuperAdmin(), which is
// where a reviewer who bookmarks this URL is actually stopped.

import AdminApp from "./AdminApp";

export default function Page() {
  return <AdminApp />;
}
