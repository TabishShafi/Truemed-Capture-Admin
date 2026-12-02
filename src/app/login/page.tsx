"use client";

import { useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
// Only the color values are used here — this page renders outside .tm-root.
import { T } from "../theme";
import { safeNextPath } from "@/lib/safeNext";
import { SIGNOUT_CLICKED_AT } from "@/lib/apiClient";

/**
 * Why the person is looking at this page, when the app sent them here.
 * `reason=idle` from useIdleLogoff, `expired=1` from apiClient's signed-out
 * redirect, `error=` from /auth/confirm's failed link exchange. A blank
 * login form after any of those reads as "the app crashed".
 */
function arrivalNotice(params: URLSearchParams): string | null {
  if (params.get("reason") === "idle") return "You were signed out after 15 minutes of inactivity.";
  if (params.get("expired") === "1") return "Your session expired; your last change may not have saved. Sign in to continue.";
  switch (params.get("error")) {
    case "link_expired":
      return "That sign-in link has expired. Request a new one below.";
    case "bad_link":
      return "That sign-in link is not valid. Request a new one below, or check that the whole link was copied.";
    default:
      return null;
  }
}

function LoginForm() {
  // Whoever lands here is signed out: purge the cached page images behind the
  // form (see api/auth/clear-cache), and finish apiClient.ts signOut()'s
  // timing — how long the whole sign-out took, click to this page.
  useEffect(() => {
    void fetch("/api/auth/clear-cache").catch(() => { /* the next sign-in fetches afresh regardless */ });
    try {
      const clickedAt = Number(sessionStorage.getItem(SIGNOUT_CLICKED_AT));
      if (clickedAt) {
        sessionStorage.removeItem(SIGNOUT_CLICKED_AT);
        console.log(`[signout] login page shown ${Date.now() - clickedAt}ms after the click`);
      }
    } catch { /* private mode etc. */ }
  }, []);
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const notice = arrivalNotice(params);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; mfa?: "verify" | "enroll" | null; chooseFacility?: boolean };
      if (!res.ok) {
        setError(data.error ?? "Could not sign in");
        return;
      }
      // Full navigation rather than a client transition: the session cookie
      // was just set, and the server needs to see it on the next request.
      //
      // safeNextPath, not the raw param: `next` rides in the URL
      // ("/login?next=...") and a bare `params.get("next") || "/"` sends the
      // browser wherever it says, including off-site ("//evil.com" parses as
      // protocol-relative). That is an open redirect on the one page that
      // fires immediately after a successful sign-in.
      const after = safeNextPath(params.get("next"));
      // Several facilities: the picker comes first, then wherever they were headed.
      const next = after;
      window.location.href = data.mfa ? `/mfa-${data.mfa}?next=${encodeURIComponent(next)}` : next;
    } catch {
      setError("Could not reach the server");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.lightGray, padding: 20 }}>
      <form
        onSubmit={submit}
        style={{ width: "100%", maxWidth: 360, background: "#fff", border: "1px solid #E2E8F0", borderRadius: 16, padding: 28 }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
          <div style={{ width: 30, height: 30, borderRadius: 10, background: `linear-gradient(135deg, ${T.blue}, ${T.green})`, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 800, fontSize: 15 }}>
            t
          </div>
          <div style={{ fontWeight: 800, fontSize: 17, color: T.navy }}>
            truemed <span style={{ fontWeight: 400, opacity: 0.6 }}>| Capture</span>
          </div>
        </div>
        <div style={{ fontSize: 12.5, color: T.midGray, marginBottom: 20 }}>Sign in to continue.</div>

        {notice && (
          <div role="status" style={{ background: "#FFFBEB", border: "1px solid #FDE68A", color: "#92400E", borderRadius: 10, padding: "7px 10px", fontSize: 12, marginBottom: 14, lineHeight: 1.5 }}>
            {notice}
          </div>
        )}

        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>EMAIL</label>
        <input
          type="email"
          className="tm-input"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="username"
          required
          // Explicit background and colorScheme: without them the input
          // inherits the OS dark theme and renders dark text on dark. No
          // inline fontSize: the stylesheet's coarse-pointer rule must be
          // able to raise it to 16px, or iOS zooms the page on focus.
          style={{ width: "100%", boxSizing: "border-box", border: "1.5px solid #CBD5E1", background: "#fff", color: T.navy, colorScheme: "light", borderRadius: 10, padding: "8px 10px", fontFamily: "inherit", marginBottom: 14 }}
        />

        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>PASSWORD</label>
        <input
          type="password"
          className="tm-input"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
          style={{ width: "100%", boxSizing: "border-box", border: "1.5px solid #CBD5E1", background: "#fff", color: T.navy, colorScheme: "light", borderRadius: 10, padding: "8px 10px", fontFamily: "inherit", marginBottom: 16 }}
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
          {busy ? "Signing in…" : "Sign in"}
        </button>

        <a
          href="/forgot-password"
          style={{ display: "block", textAlign: "center", fontSize: 11.5, fontWeight: 700, color: T.blue, marginTop: 14, textDecoration: "none" }}
        >
          Forgot password?
        </a>

        <div style={{ fontSize: 11, color: T.midGray, marginTop: 14, lineHeight: 1.5 }}>
          Accounts are created by an administrator. There is no self-registration.
        </div>
        <div style={{ fontSize: 10.5, color: "#94A3B8", marginTop: 8, lineHeight: 1.5, borderTop: "1px solid #F1F5F9", paddingTop: 8 }}>
          Every access to a patient record is logged, for HIPAA accounting-of-disclosures.
        </div>
      </form>
    </div>
  );
}

export default function LoginPage() {
  // useSearchParams needs a Suspense boundary during prerender.
  return (
    <Suspense fallback={<div style={{ minHeight: "100vh", background: T.lightGray }} />}>
      <LoginForm />
    </Suspense>
  );
}
