"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LayoutDashboard, Users as UsersIcon, Building2, History, LogOut, Coins } from "lucide-react";
import { fetchCurrentUser, signOut, type CurrentUser } from "@/lib/apiClient";
import { canUseAdmin } from "@/lib/roles";
import { T, Logo, Spinner } from "../theme";
import { SidebarToggle, useSidebarCollapsed } from "../SidebarToggle";
import { installAuditClicks, track } from "@/lib/auditTrack";
import { withViewTransition } from "../viewTransition";
import { useBreakpoint } from "../useBreakpoint";
import { useIdleLogoff } from "../useIdleLogoff";
import { ConfirmModal, type ConfirmRequest } from "../queue/modals";
import { SIDEBAR_CSS } from "./shared";
import { OverviewPanel } from "./OverviewPanel";
import { UsersPanel } from "./UsersPanel";
import { FacilitiesPanel } from "./FacilitiesPanel";
import { AuditLogPanel } from "./AuditLogPanel";
import { UsagePanel } from "./UsagePanel";

type Tab = "overview" | "users" | "facilities" | "audit" | "usage";

const NAV_ITEMS: { key: Tab; label: string; icon: React.ComponentType<{ size?: number | string }> }[] = [
  { key: "overview", label: "Overview", icon: LayoutDashboard },
  { key: "users", label: "Users", icon: UsersIcon },
  { key: "facilities", label: "Facilities", icon: Building2 },
  // Visible to facility_admin too, unlike Facilities — see the filter below.
  { key: "audit", label: "Audit log", icon: History },
  // Reducto cost — TrueMed admins only (filtered below; the API refuses anyone else).
  { key: "usage", label: "Usage", icon: Coins },
];

const TITLES: Record<Tab, string> = { overview: "Overview", users: "Users", facilities: "Facilities", audit: "Audit log", usage: "Usage — Reducto credits" };

/**
 * The admin shell: a left sidebar (icon rail at tablet width, a bottom tab
 * bar on phone), a content-area top bar carrying the page title, toast and
 * the one ConfirmModal every panel shares.
 *
 * Structural decisions (which of the three layouts renders) are made in JS
 * via useBreakpoint(), matching that hook's own stated convention — inline
 * styles beat CSS specificity here, so a responsive rule that has to win
 * against one can't be a plain media query.
 */
export default function AdminApp() {
  const [me, setMe] = useState<CurrentUser | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [tab, setTab] = useState<Tab>("overview");
  const [toast, setToast] = useState<{ text: string; kind: "ok" | "bad" } | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const breakpoint = useBreakpoint();
  const isPhone = breakpoint === "phone";
  const isTablet = breakpoint === "tablet";
  // Closed to the icon rail by the arrow beside the logo; tablet is always the rail.
  const [sidebarCollapsed, toggleSidebar] = useSidebarCollapsed();
  // Audit: named-control clicks, and each admin section opened.
  useEffect(() => installAuditClicks(), []);
  // A link to one audit entry (/admin?entry=<id>) opens the Audit log tab on it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the URL once the page exists
    if (new URLSearchParams(window.location.search).has("entry")) setTab("audit");
  }, []);
  useEffect(() => track("admin.tab", { target: tab }), [tab]);
  const isRail = isTablet || sidebarCollapsed;

  // Same inactivity control as the queue — an admin screen lists names and
  // audit rows, which is no less sensitive left on an unattended desk.
  useIdleLogoff();

  useEffect(() => {
    fetchCurrentUser()
      .then((u) => {
        // Invites are accepted in the capture app; this one has no /accept-invite.
        if (u.mustSetPassword) {
          void signOut();
          return;
        }
        if (u.mustVerifyMfa || u.mustEnrollMfa) {
          window.location.href = "/login?next=/admin";
          return;
        }
        // Sign-in already refuses anyone canUseAdmin() rejects; this covers a
        // role changed mid-session. Not the gate — every admin API route
        // enforces it itself via requireSuperAdmin().
        if (!canUseAdmin(u.role)) {
          void signOut();
          return;
        }
        setMe(u);
      })
      .catch(() => setLoadError(true));
  }, []);

  // Stable (useCallback) because the panels take it as a prop and some hold
  // it in effect dependencies; a fresh function each render would refetch
  // every time a toast appeared. The timer is tracked so a second toast
  // does not inherit the first one's fade.
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = useCallback((text: string, kind: "ok" | "bad" = "ok") => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = setTimeout(() => setToast(null), kind === "ok" ? 3500 : 6500);
  }, []);
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);
  const closeConfirm = useCallback(() => setConfirm(null), []);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      // Ends in a full navigation to /login on success, so the component
      // unmounts and there is nothing left to reset. The catch is only for a
      // request that never got there at all.
      await signOut();
    } catch {
      setSigningOut(false);
    }
  };

  if (loadError) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.lightGray }}>
        <a href="/login" style={{ color: T.blue, fontWeight: 700, fontSize: 13.5, textDecoration: "none" }}>
          Sign in to continue
        </a>
      </div>
    );
  }

  if (!me) {
    return (
      <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: T.lightGray }}>
        <Spinner size={22} />
      </div>
    );
  }

  const isSuperAdmin = me.role === "super_admin";
  const navItems = isSuperAdmin ? NAV_ITEMS : NAV_ITEMS.filter((i) => i.key !== "usage");
  const sidebarWidth = isRail ? 64 : 240;

  return (
    <div className="tm-root" style={{ display: "flex", minHeight: "100dvh", background: T.lightGray }}>
      {/* FONT_CSS comes from the root layout (theme.tsx ThemeStyles). */}
      <style>{SIDEBAR_CSS}</style>

      {/* ---- Sidebar (desktop) / icon rail (tablet). Phone gets neither —
          see the top bar and bottom tab bar below instead. ---- */}
      {!isPhone && (
        <div
          className="tm-sidebar-shell"
          style={{
            width: sidebarWidth,
            flexShrink: 0,
            background: "#fff",
            borderRight: "1px solid #E2E8F0",
            display: "flex",
            flexDirection: "column",
            padding: "20px 0",
          }}
        >
          <div style={{ padding: isRail ? "0 0 20px" : "0 14px 20px 20px", display: "flex", flexDirection: isRail ? "column" : "row", alignItems: "center", justifyContent: isRail ? "center" : "space-between", gap: 10 }}>
            {isRail ? (
              <div style={{ width: 30, height: 30, borderRadius: 10, background: `linear-gradient(135deg, ${T.blue}, ${T.green})`, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 800, fontSize: 15 }}>
                t
              </div>
            ) : (
              <Logo compact />
            )}
            {!isTablet && <SidebarToggle collapsed={sidebarCollapsed} onToggle={toggleSidebar} />}
          </div>

          {!isRail && (
            <div style={{ padding: "0 20px 12px", fontSize: 11, fontWeight: 700, color: T.midGray, letterSpacing: 0.4 }}>
              ADMIN
            </div>
          )}

          <nav style={{ display: "flex", flexDirection: "column", gap: 2, padding: "0 12px" }}>
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  className="tm-sidebar-link"
                  aria-current={tab === item.key ? "page" : undefined}
                  title={isRail ? item.label : undefined}
                  onClick={() => withViewTransition(() => setTab(item.key))}
                  style={isRail ? { justifyContent: "center", paddingLeft: 0, paddingRight: 0 } : undefined}
                >
                  <Icon size={18} />
                  {!isRail && item.label}
                </button>
              );
            })}
          </nav>

          <div style={{ flex: 1 }} />

          <div style={{ padding: "0 12px", display: "flex", flexDirection: "column", gap: 8 }}>
            {!isRail && (
              <div style={{ padding: "0 4px 4px", overflow: "hidden" }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: T.navy, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {me.email}
                </div>
                <div style={{ fontSize: 11, color: T.midGray }}>
                  {me.role === "super_admin" ? "TrueMed admin" : "Facility admin"}
                </div>
              </div>
            )}
            <button
              type="button"
              className="tm-sidebar-footer-link"
              data-audit="sign_out"
              onClick={handleSignOut}
              disabled={signingOut}
              title="Sign out"
              style={isRail ? { justifyContent: "center" } : undefined}
            >
              {signingOut ? <Spinner size={14} /> : <LogOut size={15} />}
              {!isRail && (signingOut ? "Signing out…" : "Sign out")}
            </button>
          </div>
        </div>
      )}

      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
        {/* ---- Phone top bar ---- */}
        {isPhone && (
          <div className="tm-phone-top" style={{ background: "#fff", borderBottom: "1px solid #E2E8F0", padding: "10px 14px", display: "flex", alignItems: "center", gap: 10 }}>
            <Logo compact />
            <div style={{ fontSize: 10.5, fontWeight: 700, color: T.midGray, letterSpacing: 0.4 }}>ADMIN</div>
            <div style={{ flex: 1 }} />
            <button
              type="button"
              className="tm-sidebar-footer-link"
              style={{ width: "auto", padding: "6px 8px" }}
              data-audit="sign_out"
              onClick={handleSignOut}
              disabled={signingOut}
              aria-label="Sign out"
            >
              {signingOut ? <Spinner size={14} /> : <LogOut size={15} />}
            </button>
          </div>
        )}

        {/* ---- Content top bar: the page title nothing in this screen had before ---- */}
        <div style={{ background: "#fff", borderBottom: "1px solid #E2E8F0", padding: "14px 20px", flexShrink: 0 }}>
          <div style={{ fontSize: 17, fontWeight: 800, color: T.navy }}>{TITLES[tab]}</div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 20, paddingBottom: isPhone ? 76 : 20 }}>
          {/* A content column, not a full-bleed one — on a wide monitor an
              unconstrained table stretches its columns apart until a
              one-row list looks broken. 1280px keeps every panel's cards
              and tables at a readable, intentional width; nothing below
              that width ever notices the cap. */}
          <div style={{ maxWidth: 1280 }}>
            {tab === "overview" && <OverviewPanel me={me} onToast={showToast} />}
            {tab === "users" && <UsersPanel me={me} onToast={showToast} onConfirm={setConfirm} />}
            {tab === "facilities" && isSuperAdmin && <FacilitiesPanel onToast={showToast} onConfirm={setConfirm} />}
            {tab === "audit" && <AuditLogPanel me={me} onToast={showToast} />}
            {tab === "usage" && isSuperAdmin && <UsagePanel onToast={showToast} />}
          </div>
        </div>
      </div>

      {/* ---- Phone bottom tab bar — the sidebar's phone-tier replacement ---- */}
      {isPhone && (
        <div
          className="tm-toast-anchor tm-phone-tabs"
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            height: 56,
            background: "#fff",
            borderTop: "1px solid #E2E8F0",
            boxShadow: "0 -8px 24px rgba(15,23,42,.06)",
            display: "flex",
            zIndex: 60,
          }}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                className="tm-tabbar-link"
                aria-current={tab === item.key ? "page" : undefined}
                onClick={() => withViewTransition(() => setTab(item.key))}
              >
                <Icon size={18} />
                {item.label}
              </button>
            );
          })}
        </div>
      )}

      {confirm && <ConfirmModal req={confirm} onClose={closeConfirm} />}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="toast"
          style={{
            position: "fixed",
            // The phone bottom tab bar occupies the space this used to sit
            // in — without the offset the toast renders underneath it.
            bottom: isPhone ? 72 : 20,
            left: "50%",
            transform: "translateX(-50%)",
            maxWidth: "min(92vw, 480px)",
            background: toast.kind === "ok" ? T.navy : T.red,
            color: "#fff",
            borderRadius: 12,
            padding: "10px 16px",
            fontSize: 12.5,
            fontWeight: 600,
            boxShadow: "0 8px 24px rgba(0,0,0,.25)",
            zIndex: 80,
          }}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
