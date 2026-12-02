"use client";

// Primitives shared by the three admin panels (Overview/Users/Facilities) and
// nothing outside admin — matching the same "used by more than one screen in
// this area, lives in that area's own shared file" convention queue/shared.ts
// already establishes for the queue screen. Anything used by exactly one
// panel belongs in that panel's own file, not here.
//
// Every value here replaces something that used to be independently defined
// (and drifting) in two or three places — see the redesign plan for exactly
// which lines each one replaces. None of this changes what any screen DOES;
// it only stops three files from hand-rolling the same pixel shape three
// slightly-different ways.

import type { ReactNode, SelectHTMLAttributes } from "react";
import { ChevronDown, ArrowUp, ArrowDown } from "lucide-react";
import { T } from "../theme";

/* ================================================================
   Badge — replaces UsersPanel's pill()/StatusPill and the two ad-hoc
   pill spans in FacilitiesPanel (status, and "Configured"/"Incomplete").
================================================================ */
export type BadgeTone = "success" | "warning" | "danger" | "info" | "neutral";

export const BADGE_TONES: Record<BadgeTone, { bg: string; fg: string }> = {
  success: { bg: T.successBg, fg: T.successFg },
  warning: { bg: T.warningBg, fg: T.warningFg },
  danger: { bg: T.dangerBg, fg: T.dangerFg },
  info: { bg: T.infoBg, fg: T.infoFg },
  neutral: { bg: T.neutralBg, fg: T.neutralFg },
};

export function Badge({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  const { bg, fg } = BADGE_TONES[tone];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        fontSize: 11,
        fontWeight: 700,
        padding: "3px 9px",
        borderRadius: 999,
        lineHeight: "16px",
        whiteSpace: "nowrap",
        background: bg,
        color: fg,
      }}
    >
      {children}
    </span>
  );
}

/* ================================================================
   Select — a thin wrapper around the native <select>, not a custom
   listbox. Five dropdowns don't justify hand-rolling keyboard nav and
   mobile picker behavior the platform already gets right; this only
   fixes what was actually broken — no focus ring, and every browser's
   inconsistent native arrow — by applying .tm-input (which already
   defines a focus ring nothing currently used) and drawing one
   consistent chevron over an appearance:none select.
================================================================ */
export function Select({
  style,
  disabled,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div style={{ position: "relative", width: style?.width ?? "100%" }}>
      <select
        {...props}
        disabled={disabled}
        className="tm-input"
        style={{
          width: "100%",
          appearance: "none",
          WebkitAppearance: "none",
          paddingRight: 30,
          cursor: disabled ? "default" : "pointer",
          ...style,
        }}
      />
      <ChevronDown
        size={14}
        style={{
          position: "absolute",
          right: 10,
          top: "50%",
          transform: "translateY(-50%)",
          pointerEvents: "none",
          color: T.midGray,
        }}
      />
    </div>
  );
}

/* ================================================================
   FilterPills — replaces UsersPanel's inline All/Active/Pending/
   Deactivated toggle group. Generic so FacilitiesPanel can adopt the
   same Active/Deactivated filter later without re-deriving this.
================================================================ */
export function FilterPills<T extends string>({
  options,
  value,
  onChange,
}: {
  /** `count` is optional: a pill whose number would only be "rows loaded so far" is better off without one. */
  options: { key: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div style={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
      {options.map((opt) => {
        const active = value === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onChange(opt.key)}
            aria-pressed={active}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              height: 28,
              padding: "0 10px",
              borderRadius: 999,
              border: "none",
              cursor: "pointer",
              fontFamily: "inherit",
              fontSize: 12,
              fontWeight: 700,
              background: active ? T.navy : "transparent",
              color: active ? "#fff" : T.navy,
            }}
          >
            {opt.label}
            {opt.count !== undefined && (
              <span
                style={{
                  fontFamily: "var(--font-mono), monospace",
                  fontWeight: 600,
                  opacity: active ? 0.85 : 0.6,
                }}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ================================================================
   Table shell — the white-card + toolbar + column-header + skeleton/
   error/empty pieces, independently re-implemented today in both
   UsersPanel and FacilitiesPanel. Kept as composable pieces rather
   than one generic <DataTable rows columns render/> — the two tables'
   row content is genuinely different, and a render-prop abstraction
   over two consumers would hide that behind indirection for no
   real gain. The actual column-width strings stay in each panel file
   as named exports, exactly where QUEUE_COLUMNS lives next to the
   queue table that uses it — not centralized here, because the two
   admin tables don't share one column shape.
================================================================ */
export function TablePanel({ children }: { children: ReactNode }) {
  return (
    <div style={{ background: "#fff", border: "1px solid #E2E8F0", borderRadius: 14, overflow: "hidden", boxShadow: T.shadowCard }}>
      {children}
    </div>
  );
}

export function TableToolbar({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        minHeight: 48,
        padding: "0 16px",
        background: "#F8FAFC",
        borderBottom: "1px solid #E2E8F0",
        display: "flex",
        alignItems: "center",
        gap: 12,
        flexWrap: "wrap",
      }}
    >
      {children}
    </div>
  );
}

export function TableColumnHeader({
  columns,
  labels,
  isPhone,
}: {
  columns: string;
  labels: ReactNode[];
  isPhone: boolean;
}) {
  if (isPhone) return null;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: columns,
        alignItems: "center",
        columnGap: 12,
        height: 36,
        padding: "0 16px",
        fontSize: 10.5,
        fontWeight: 800,
        color: T.midGray,
        textTransform: "uppercase",
        letterSpacing: 0.5,
        borderBottom: "1px solid #E2E8F0",
      }}
    >
      {labels.map((label, i) => (
        <div key={i}>{label}</div>
      ))}
    </div>
  );
}

export function TableSkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <div style={{ padding: 20 }}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} style={{ display: "flex", gap: 12, height: 40, alignItems: "center", opacity: 1 - i * 0.25 }}>
          <div className="tm-skeleton" style={{ height: 12, width: "40%" }} />
          <div className="tm-skeleton" style={{ height: 12, width: 80 }} />
          <div className="tm-skeleton" style={{ height: 18, width: 90, borderRadius: 999 }} />
        </div>
      ))}
    </div>
  );
}

export function TableErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="tm-appear" style={{ padding: 20 }}>
      <div
        style={{
          background: T.dangerBg,
          border: "1px solid #FECACA",
          color: T.dangerFg,
          borderRadius: 10,
          padding: "10px 12px",
          fontSize: 12.5,
          marginBottom: 10,
        }}
      >
        {message}
      </div>
      <button type="button" className="tm-btn tm-btn-ghost" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

export function TableEmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="tm-appear" style={{ height: 140, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: T.navy }}>{title}</div>
      <div style={{ fontSize: 12, color: T.midGray }}>{body}</div>
    </div>
  );
}

/**
 * Structural layout only — mirrors Worklist.tsx's queueRowLayout(isPhone)
 * exactly, parameterized on `columns` since the two admin tables don't share
 * one column template. Per-row borders are NOT included here (same as
 * queueRowLayout): they depend on the row's index, which this helper doesn't
 * have, so callers add `borderTop` themselves.
 */
export function tableRowLayout(isPhone: boolean, columns: string): React.CSSProperties {
  return isPhone
    ? { display: "flex", flexDirection: "column", gap: 6, padding: "10px 16px" }
    : { display: "grid", gridTemplateColumns: columns, alignItems: "center", columnGap: 12, minHeight: 48, padding: "0 16px" };
}

/* ================================================================
   StatCard — elevates OverviewPanel's Tile with an optional icon, tone
   and trend. `trend` is pre-formatted by the caller (see OverviewPanel's
   intakeDelta) rather than computed here — this component stays
   presentation-only, and only honest, backend-computed deltas get one:
   a snapshot count like "needs attention" has no historical baseline to
   compare against without a new snapshot-history table, so it doesn't
   get a trend just to fill the space.
================================================================ */
export function StatCard({
  label,
  value,
  icon: Icon,
  tone,
  trend,
}: {
  label: string;
  value: number | string;
  icon?: React.ComponentType<{ size?: number | string }>;
  tone?: BadgeTone;
  trend?: { direction: "up" | "down" | "flat"; label: string };
}) {
  const toneColors = tone ? BADGE_TONES[tone] : null;
  return (
    <div
      style={{
        background: "#fff",
        border: "1px solid #E2E8F0",
        borderRadius: 12,
        padding: "14px 16px",
        minWidth: 150,
        display: "flex",
        alignItems: "center",
        gap: 12,
        boxShadow: T.shadowCard,
      }}
    >
      {Icon && (
        <div
          style={{
            width: 36,
            height: 36,
            borderRadius: 12,
            background: toneColors?.bg ?? T.lightGray,
            color: toneColors?.fg ?? T.midGray,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
          }}
        >
          <Icon size={18} />
        </div>
      )}
      <div style={{ minWidth: 0 }}>
        <dt style={{ fontSize: 11, fontWeight: 700, color: T.midGray, textTransform: "uppercase", letterSpacing: 0.4 }}>
          {label}
        </dt>
        <dd
          style={{
            margin: "2px 0 0",
            fontSize: 24,
            fontWeight: 800,
            color: toneColors?.fg ?? T.navy,
            fontFamily: "var(--font-mono), monospace",
          }}
        >
          {value}
        </dd>
        {trend && (
          <div style={{ display: "flex", alignItems: "center", gap: 3, marginTop: 2, fontSize: 11, fontWeight: 700, color: trend.direction === "up" ? T.green : T.midGray }}>
            {trend.direction === "up" && <ArrowUp size={11} />}
            {trend.direction === "down" && <ArrowDown size={11} />}
            {trend.label}
          </div>
        )}
      </div>
    </div>
  );
}

/* ================================================================
   Sidebar navigation — the admin shell's own nav styling. Both this and
   CaptureApp.tsx's sidebar moved to the same light "Clinical Clarity"
   surface (see DESIGN.md) — they still read from two separate stylesheets
   rather than one shared one, per the existing "used by one screen, lives in
   that screen's area" convention, even though the two now look alike.
================================================================ */
export const SIDEBAR_CSS = `
.tm-sidebar-link { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px; border: none; border-radius: 10px; background: none; color: #475569; font-family: inherit; font-size: 13px; font-weight: 700; cursor: pointer; text-decoration: none; transition: background .15s ease, color .15s ease; }
.tm-sidebar-link[aria-current="page"] { color: ${T.blue}; background: #E0F2FE; }
@media (hover: hover) {
  .tm-sidebar-link:not([aria-current="page"]):hover { color: ${T.navy}; background: #F1F5F9; }
}
.tm-sidebar-footer-link { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 10px; border-radius: 10px; border: 1px solid #E2E8F0; background: #fff; color: ${T.navy}; font-family: inherit; font-size: 12px; font-weight: 700; cursor: pointer; text-decoration: none; transition: background .15s ease; }
@media (hover: hover) {
  .tm-sidebar-footer-link:hover { background: #F1F5F9; }
}
.tm-tabbar-link { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; flex: 1; padding: 6px 0; border: none; background: none; color: #94A3B8; font-family: inherit; font-size: 10px; font-weight: 700; cursor: pointer; }
.tm-tabbar-link[aria-current="page"] { color: ${T.blue}; }
`;
