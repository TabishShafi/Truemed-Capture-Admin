"use client";

import { useEffect, useRef, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { T, Spinner } from "../theme";
import { safeNextPath } from "@/lib/safeNext";
import { fetchCurrentUser, enrollMfa, verifyMfa, type MfaEnrollment } from "@/lib/apiClient";

const cardStyle: React.CSSProperties = { width: "100%", maxWidth: 360, background: "#fff", border: "1px solid #E2E8F0", borderRadius: 16, padding: 28 };
const inputStyle: React.CSSProperties = { width: "100%", boxSizing: "border-box", border: "1.5px solid #CBD5E1", background: "#fff", color: T.navy, colorScheme: "light", borderRadius: 10, padding: "8px 10px", fontSize: 13.5, fontFamily: "inherit", letterSpacing: 3, textAlign: "center" };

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
 * Sets up TOTP for an account with no verified factor yet — reached either
 * voluntarily or because /api/auth/me's mustEnrollMfa said this is now
 * required. If the account turns out to already have a verified factor
 * (mustVerifyMfa instead — wrong page, e.g. a stale bookmark, or the deadline-
 * only redirect in proxy.ts, which can't tell the two states apart itself —
 * see its own comment), this bounces to /mfa-verify rather than showing a QR
 * code for a factor that would just be a confusing extra.
 */
function EnrollForm() {
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));

  const [loading, setLoading] = useState(true);
  const [redirecting, setRedirecting] = useState(false);
  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Enrollment starts ONCE per page: React runs this effect twice in
  // development, and two parallel starts raced — the second removed the
  // first's factor, so the QR on screen belonged to a factor already gone.
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    fetchCurrentUser()
      .then((me) => {
        if (me.mustVerifyMfa) {
          setRedirecting(true);
          window.location.href = `/mfa-verify?next=${encodeURIComponent(next)}`;
          return;
        }
        return enrollMfa().then(setEnrollment);
      })
      // The server says why (a factor already exists, TOTP is switched off on
      // the auth project, the session needs its challenge first); a generic
      // line hid all of that behind "try reloading".
      .catch((err: unknown) => setError(err instanceof Error && err.message ? `Could not start enrollment: ${err.message}` : "Could not start enrollment. Try reloading the page."))
      .finally(() => setLoading(false));
  }, [next]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollment) return;
    setError(null);
    setBusy(true);
    try {
      await verifyMfa(enrollment.factorId, code);
      window.location.href = next;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Incorrect code");
      setCode("");
    } finally {
      setBusy(false);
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

  if (!enrollment) {
    return (
      <div style={cardStyle}>
        <Header />
        <div style={{ background: "#FEF2F2", border: "1px solid #FECACA", color: "#B91C1C", borderRadius: 10, padding: "7px 10px", fontSize: 12, marginTop: 20 }}>
          {error ?? "Could not start enrollment."}
        </div>
      </div>
    );
  }

  return (
    <div style={cardStyle}>
      <Header />
      <div style={{ fontSize: 12.5, color: T.midGray, margin: "12px 0 18px" }}>
        Scan this code with an authenticator app (Google Authenticator, 1Password, Authy), then enter the 6-digit code it shows.
      </div>

      <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- data: URI from Supabase, not a static asset Next can optimise */}
        <img src={enrollment.qrCode} alt="Scan with your authenticator app" width={180} height={180} style={{ border: "1px solid #E2E8F0", borderRadius: 10 }} />
      </div>

      <div style={{ fontSize: 11, color: T.midGray, textAlign: "center", marginBottom: 18 }}>
        Can&apos;t scan it? Enter this code manually: <code style={{ fontWeight: 700, color: T.navy }}>{enrollment.secret}</code>
      </div>

      <form onSubmit={submit}>
        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>6-DIGIT CODE</label>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          autoFocus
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
          disabled={busy || code.length !== 6}
          style={{ width: "100%", background: busy || code.length !== 6 ? "#C9CDD4" : T.blue, color: "#fff", border: "none", borderRadius: 12, padding: "10px 16px", fontWeight: 800, fontSize: 13.5, cursor: busy ? "default" : "pointer" }}
        >
          {busy ? "Verifying…" : "Verify and turn on"}
        </button>
      </form>
    </div>
  );
}

export default function MfaEnrollPage() {
  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.lightGray, padding: 20 }}>
      <Suspense fallback={<div style={cardStyle} />}>
        <EnrollForm />
      </Suspense>
    </div>
  );
}
