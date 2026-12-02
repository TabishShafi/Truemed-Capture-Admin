"use client";

import { useEffect, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { T, Spinner } from "../theme";
import { safeNextPath } from "@/lib/safeNext";
import { fetchCurrentUser, fetchMfaFactor, verifyMfa, resetMfa } from "@/lib/apiClient";

const cardStyle: React.CSSProperties = { width: "100%", maxWidth: 360, background: "#fff", border: "1px solid #E2E8F0", borderRadius: 16, padding: 28 };
// No inline fontSize — see login/page.tsx: the coarse-pointer rule must win.
const inputStyle: React.CSSProperties = { width: "100%", boxSizing: "border-box", border: "1.5px solid #CBD5E1", background: "#fff", color: T.navy, colorScheme: "light", borderRadius: 10, padding: "8px 10px", fontFamily: "inherit", letterSpacing: 3, textAlign: "center" };

function Header() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
      <div style={{ width: 30, height: 30, borderRadius: 10, background: `linear-gradient(135deg, ${T.blue}, ${T.green})`, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 800, fontSize: 15 }}>
        t
      </div>
      <div style={{ fontWeight: 800, fontSize: 17, color: T.navy }}>
        truemed <span style={{ fontWeight: 400, opacity: 0.6 }}>| Capture</span>
      </div>
    </div>
  );
}

/**
 * The daily TOTP challenge — reached with a real password/recovery session
 * already established (aal1) but not yet the aal2 this app requires (see
 * checkGates() in lib/auth.ts, the actual enforcement; this page is UX only,
 * same as every other optimistic redirect in this app).
 *
 * The "lost your authenticator" path deliberately does NOT let a plain aal1
 * session strip its own factor here — that is the exact bypass the reference
 * app shipped and later had to fix (AUTHZ-VULN-09/18/19). Resetting is only
 * offered when this session is itself recovery-origin (isRecoveryOrigin,
 * carried over from having just clicked an emailed link); everyone else is
 * sent to request one via /forgot-password first.
 */
function VerifyForm() {
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));

  const [loading, setLoading] = useState(true);
  const [redirecting, setRedirecting] = useState(false);
  const [factorId, setFactorId] = useState<string | null>(null);
  const [canReset, setCanReset] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    fetchCurrentUser()
      .then((me) => {
        if (me.mustEnrollMfa) {
          setRedirecting(true);
          window.location.href = `/mfa-enroll?next=${encodeURIComponent(next)}`;
          return;
        }
        if (!me.mustVerifyMfa) {
          setRedirecting(true);
          window.location.href = next;
          return;
        }
        setCanReset(me.isRecoveryOrigin);
        return fetchMfaFactor().then((f) => setFactorId(f.factorId));
      })
      .catch(() => setError("Could not load your account. Try reloading the page."))
      .finally(() => setLoading(false));
  }, [next]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) return;
    setError(null);
    setBusy(true);
    try {
      await verifyMfa(factorId, code);
      window.location.href = next;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Incorrect code");
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  const doReset = async () => {
    setError(null);
    setResetting(true);
    try {
      await resetMfa();
      window.location.href = `/mfa-enroll?next=${encodeURIComponent(next)}`;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset two-factor authentication");
      setResetting(false);
    }
  };

  if (loading || redirecting) {
    return (
      <div style={cardStyle}>
        <Header />
        <div style={{ display: "flex", justifyContent: "center", padding: "30px 0" }}>
          <Spinner />
        </div>
      </div>
    );
  }

  return (
    <div style={cardStyle}>
      <Header />
      <div style={{ fontSize: 12.5, color: T.midGray, margin: "12px 0 18px" }}>
        Enter the 6-digit code from your authenticator app.
      </div>

      <form onSubmit={submit}>
        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>6-DIGIT CODE</label>
        <input
          type="text"
          className="tm-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          autoFocus
          required
          disabled={!factorId}
          style={{ ...inputStyle, marginBottom: 16 }}
        />

        {error && (
          <div style={{ background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", borderRadius: 10, padding: "7px 10px", fontSize: 12, marginBottom: 14 }}>
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={busy || !factorId || code.length !== 6}
          style={{ width: "100%", background: busy || !factorId || code.length !== 6 ? "#C9CDD4" : T.blue, color: "#fff", border: "none", borderRadius: 12, padding: "10px 16px", fontWeight: 800, fontSize: 13.5, cursor: busy ? "default" : "pointer" }}
        >
          {busy ? "Verifying…" : "Verify"}
        </button>
      </form>

      {canReset ? (
        <button
          type="button"
          onClick={doReset}
          disabled={resetting}
          style={{ display: "block", width: "100%", textAlign: "center", fontSize: 11.5, fontWeight: 700, color: T.blue, marginTop: 16, background: "none", border: "none", cursor: resetting ? "default" : "pointer", padding: 0 }}
        >
          {resetting ? "Resetting…" : "Lost your device? Reset two-factor authentication"}
        </button>
      ) : (
        <a
          href="/forgot-password"
          style={{ display: "block", textAlign: "center", fontSize: 11.5, fontWeight: 700, color: T.blue, marginTop: 16, textDecoration: "none" }}
        >
          Lost your device? Reset your password to continue
        </a>
      )}
    </div>
  );
}

export default function MfaVerifyPage() {
  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.lightGray, padding: 20 }}>
      <Suspense fallback={<div style={cardStyle} />}>
        <VerifyForm />
      </Suspense>
    </div>
  );
}
