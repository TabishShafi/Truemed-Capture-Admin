"use client";

import { useState } from "react";
import { T } from "../theme";

/**
 * The password form shared by /accept-invite and /reset-password.
 *
 * Both pages are the same request once a session exists — POST a new password
 * to /api/auth/set-password — and keeping one implementation means the two
 * flows cannot quietly drift apart on validation or error handling. Only the
 * copy above the form differs, which each page supplies.
 */
export function SetPasswordForm({ submitLabel }: { submitLabel: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One toggle for both fields: a password typed twice blind is the usual
  // reason the two do not match.
  const [show, setShow] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 12) {
      setError("Use at least 12 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords don't match.");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/auth/set-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; next?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not set your password");
        return;
      }
      // Full navigation, not a client transition: the server needs to see the
      // session on the next request, same reasoning as login/page.tsx.
      window.location.href = data.next ?? "/";
    } catch {
      setError("Could not reach the server");
    } finally {
      setBusy(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: "100%",
    boxSizing: "border-box",
    border: "1.5px solid #CBD5E1",
    background: "#fff",
    color: T.navy,
    colorScheme: "light",
    borderRadius: 10,
    padding: "8px 10px",
    // No inline fontSize — see login/page.tsx: the coarse-pointer rule must win.
    fontFamily: "inherit",
    marginBottom: 14,
  };

  return (
    <form onSubmit={submit}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 4 }}>
        <label style={{ fontSize: 11.5, fontWeight: 700, color: T.midGray }}>NEW PASSWORD</label>
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-pressed={show}
          style={{ background: "none", border: "none", padding: 0, fontSize: 11.5, fontWeight: 700, color: T.blue, cursor: "pointer", fontFamily: "inherit" }}
        >
          {show ? "Hide" : "Show"}
        </button>
      </div>
      <input
        type={show ? "text" : "password"}
        className="tm-input"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="new-password"
        autoFocus
        required
        minLength={12}
        aria-describedby="password-help"
        style={{ ...inputStyle, marginBottom: 4 }}
      />
      {/* The rule stated up front, not only in the error after a rejected try. */}
      <div id="password-help" style={{ fontSize: 11.5, color: password.length > 0 && password.length < 12 ? "#B45309" : T.midGray, marginBottom: 14 }}>
        At least 12 characters{password.length > 0 && password.length < 12 ? ` — ${12 - password.length} more to go` : ""}.
      </div>

      <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>
        CONFIRM PASSWORD
      </label>
      <input
        type={show ? "text" : "password"}
        className="tm-input"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        autoComplete="new-password"
        required
        style={{ ...inputStyle, marginBottom: 16 }}
      />

      {error && (
        <div style={{ background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", borderRadius: 10, padding: "7px 10px", fontSize: 12, marginBottom: 14 }}>
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={busy}
        style={{ width: "100%", background: busy ? "#C9CDD4" : T.blue, color: "#fff", border: "none", borderRadius: 12, padding: "10px 16px", fontWeight: 800, fontSize: 13.5, cursor: busy ? "default" : "pointer" }}
      >
        {busy ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}
