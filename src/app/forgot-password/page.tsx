"use client";

import { useState } from "react";
// Only the color values are used here — this page renders outside .tm-root,
// same reasoning as login/page.tsx.
import { T } from "../theme";
import { withViewTransition } from "../viewTransition";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
    } finally {
      // The server answers the same way whether or not the address has an
      // account — so this page has nothing to branch on either. Showing the
      // same confirmation regardless (including on a network error, since a
      // real failure and a fake success must look identical from here) is
      // what keeps that guarantee from leaking one layer up.
      setBusy(false);
      withViewTransition(() => setSent(true));
    }
  };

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

        {sent ? (
          <>
            <div style={{ fontSize: 13, color: T.navy, marginTop: 20, marginBottom: 4, fontWeight: 700 }}>
              Check your email
            </div>
            <div style={{ fontSize: 12.5, color: T.midGray, lineHeight: 1.6, marginBottom: 20 }}>
              If {email.trim() || "that address"} has an account, a reset link is on its way. It may take a
              minute to arrive.
            </div>
            <a
              href="/login"
              style={{ display: "block", textAlign: "center", fontSize: 12.5, fontWeight: 700, color: T.blue, textDecoration: "none" }}
            >
              Back to sign in
            </a>
          </>
        ) : (
          <form onSubmit={submit}>
            <div style={{ fontSize: 12.5, color: T.midGray, margin: "20px 0" }}>
              Enter your email and we&rsquo;ll send you a link to reset your password.
            </div>

            <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>EMAIL</label>
            <input
              type="email"
              className="tm-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              autoFocus
              required
              // Explicit background and colorScheme: without them the input
              // inherits the OS dark theme and renders dark text on dark. No
              // inline fontSize — see login/page.tsx.
              style={{ width: "100%", boxSizing: "border-box", border: "1.5px solid #CBD5E1", background: "#fff", color: T.navy, colorScheme: "light", borderRadius: 10, padding: "8px 10px", fontFamily: "inherit", marginBottom: 16 }}
            />

            <button
              type="submit"
              disabled={busy}
              style={{ width: "100%", background: busy ? "#C9CDD4" : T.blue, color: "#fff", border: "none", borderRadius: 12, padding: "10px 16px", fontWeight: 800, fontSize: 13.5, cursor: busy ? "default" : "pointer" }}
            >
              {busy ? "Sending…" : "Send reset link"}
            </button>

            <a
              href="/login"
              style={{ display: "block", textAlign: "center", fontSize: 11.5, color: T.midGray, marginTop: 14, textDecoration: "none" }}
            >
              Back to sign in
            </a>
          </form>
        )}
      </div>
    </div>
  );
}
