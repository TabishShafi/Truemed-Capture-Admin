"use client";

import { T } from "../theme";
import { SetPasswordForm } from "../auth/SetPasswordForm";

/**
 * Where a password reset is completed.
 *
 * Not in PUBLIC_PATHS. /auth/confirm has already exchanged the emailed link
 * for a session by the time anyone arrives here — see the note on
 * /accept-invite, which shares the same reasoning.
 */
export default function ResetPasswordPage() {
  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.lightGray, padding: 20 }}>
      <div style={{ width: "100%", maxWidth: 360, background: "#fff", border: "1px solid #E2E8F0", borderRadius: 16, padding: 28 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
          <div style={{ width: 30, height: 30, borderRadius: 10, background: `linear-gradient(135deg, ${T.blue}, ${T.green})`, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 800, fontSize: 15 }}>
            t
          </div>
          <div style={{ fontWeight: 800, fontSize: 17, color: T.navy }}>
            truemed <span style={{ fontWeight: 400, opacity: 0.6 }}>| Capture</span>
          </div>
        </div>
        <div style={{ fontSize: 12.5, color: T.midGray, margin: "20px 0" }}>Choose a new password.</div>

        <SetPasswordForm submitLabel="Set new password" />
      </div>
    </div>
  );
}
