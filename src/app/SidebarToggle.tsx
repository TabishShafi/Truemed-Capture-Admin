// The sidebar's open/closed toggle, shared by CaptureApp and the admin panel.
// Its own file, not theme.tsx: theme is imported by the unit checks, which run
// under the react-server condition where lucide-react's icons cannot load.

"use client";

import React, { useEffect, useState } from "react";
import { ChevronsLeft, ChevronsRight } from "lucide-react";
import { T } from "./theme";

/**
 * The desktop sidebar's "closed" state — the same 64px icon rail tablet width
 * uses — remembered per browser. Shared by CaptureApp and the admin panel so
 * closing it in one leaves it closed in the other. localStorage, because it is
 * a viewing convenience, not a setting worth a round-trip; it can be missing
 * or throw (private window), and then the sidebar simply starts open.
 */
const SIDEBAR_KEY = "tm-sidebar-collapsed";
export function useSidebarCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read after hydration: the server render has no localStorage
      setCollapsed(localStorage.getItem(SIDEBAR_KEY) === "1");
    } catch {}
  }, []);
  const toggle = () =>
    setCollapsed((c) => {
      try { localStorage.setItem(SIDEBAR_KEY, c ? "0" : "1"); } catch {}
      return !c;
    });
  return [collapsed, toggle];
}

/** The arrow that closes the sidebar to its icon rail, and opens it again. */
export const SidebarToggle = ({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) => (
  <button
    type="button"
    data-audit="sidebar_toggle"
    onClick={onToggle}
    title={collapsed ? "Open sidebar" : "Close sidebar"}
    aria-label={collapsed ? "Open sidebar" : "Close sidebar"}
    aria-expanded={!collapsed}
    className="tm-btn"
    style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 28, height: 28, padding: 0, border: "1px solid #E2E8F0", borderRadius: 9, background: "#fff", color: T.midGray, cursor: "pointer", flexShrink: 0 }}
  >
    {collapsed ? <ChevronsRight size={15} /> : <ChevronsLeft size={15} />}
  </button>
);
