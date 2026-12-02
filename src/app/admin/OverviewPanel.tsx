"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Clock, Send, FileText, Users, Mail, UserX, Building2, Percent, Radio } from "lucide-react";
import { fetchAdminOverview, type AdminOverview, type CurrentUser } from "@/lib/apiClient";
import { T } from "../theme";
import { useBreakpoint } from "../useBreakpoint";
import { StatCard, TablePanel, TableColumnHeader, tableRowLayout, Select } from "./shared";
import { IntakeTrendChart, StatusBreakdownChart } from "./charts";

const WINDOW_OPTIONS = [7, 14, 30] as const;

/** [Facility] [Total] [Needs attention] [Today] [Exception rate] */
const FACILITY_BREAKDOWN_COLUMNS = "1.6fr 90px 140px 90px 130px";

/**
 * Cheap, honest stats — see lib/adminStats.ts. No per-reviewer productivity
 * counts: a leaderboard of who resolved the most fields is surveillance of
 * clinical staff, not an operations metric, and nobody asked for one.
 */
export function OverviewPanel({ me, onToast }: { me: CurrentUser; onToast: (text: string, kind?: "ok" | "bad") => void }) {
  const isPhone = useBreakpoint() === "phone";
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<7 | 14 | 30>(7);

  // Sequence counter: a 7-day answer arriving after the 30-day request was
  // made must not overwrite it. Nothing is set synchronously here — the
  // error clears when the next answer lands, not when the request goes out.
  const seq = useRef(0);
  const load = useCallback(() => {
    const mine = ++seq.current;
    fetchAdminOverview(undefined, days)
      .then((d) => {
        if (mine !== seq.current) return;
        setData(d);
        setError(null);
      })
      .catch((err) => {
        if (mine !== seq.current) return;
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        onToast(message, "bad");
      });
  }, [days, onToast]);

  // Re-fetches from the start whenever the window changes — the trend chart
  // and delta are the only things it drives; see AdminOverview's doc comments.
  useEffect(load, [load]);

  if (error) {
    return (
      <div style={{ background: "#fff", border: "1px solid #E2E8F0", borderRadius: 14, padding: 20 }}>
        <div style={{ background: T.dangerBg, border: "1px solid #FECACA", color: T.dangerFg, borderRadius: 10, padding: "10px 12px", fontSize: 12.5, marginBottom: 10 }}>
          {error}
        </div>
        <button className="tm-btn tm-btn-ghost" onClick={load}>Try again</button>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="tm-skeleton" style={{ width: 150, height: 68, borderRadius: 12, opacity: 1 - i * 0.15 }} />
        ))}
      </div>
    );
  }

  const needsAttention = data.queueByStatus.review + data.queueByStatus.exception;
  const total = Object.values(data.queueByStatus).reduce((a, b) => a + b, 0);

  // The one stat card with an honest trend — see AdminOverview.intakeDelta.
  const { pctChange } = data.intakeDelta;
  const totalTrend =
    pctChange === null
      ? undefined
      : {
          direction: (pctChange > 0 ? "up" : pctChange < 0 ? "down" : "flat") as "up" | "down" | "flat",
          label: `${pctChange > 0 ? "+" : ""}${pctChange}% vs prior ${days} days`,
        };

  return (
    <div>
      <div style={{ fontSize: 13, color: T.midGray, marginBottom: 16 }}>
        {me.role === "super_admin" && !data.scope.facilityId
          ? "Every facility."
          : data.scope.facilityName ?? "This facility."}
      </div>

      {/* Two grids, not one seven-card one — each sized to its own item count
          (4, then 3) rather than auto-fit across all seven, which is what
          left "Total requisitions" alone on a near-empty second row: seven
          160px-minimum cards don't divide evenly into most viewport widths,
          but four do, and three do, so each row now fills edge to edge. Also
          a real split, not just a layout fix: row one is live queue counts,
          row two is computed rates + the one card with a trend. */}
      <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, margin: "0 0 12px" }}>
        <StatCard label="Needs attention" value={needsAttention} icon={AlertTriangle} tone={needsAttention > 0 ? "warning" : undefined} />
        <StatCard label="Ready to send" value={data.queueByStatus.auto} icon={Check} tone="success" />
        <StatCard label="Processing" value={data.queueByStatus.processing} icon={Clock} tone="info" />
        <StatCard label="Sent" value={data.queueByStatus.sent} icon={Send} />
      </dl>
      <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, margin: "0 0 20px" }}>
        <StatCard
          label="Auto-verified (open queue)"
          value={data.autoVerified.rate === null ? "—" : `${data.autoVerified.rate}%`}
          icon={Percent}
          tone={data.autoVerified.rate !== null && data.autoVerified.rate >= 80 ? "success" : undefined}
        />
        <StatCard
          label="Dispatch success"
          value={data.dispatchSuccess.rate === null ? "—" : `${data.dispatchSuccess.rate}%`}
          icon={Radio}
          tone={data.dispatchSuccess.rate !== null && data.dispatchSuccess.rate >= 95 ? "success" : data.dispatchSuccess.rate !== null ? "warning" : undefined}
        />
        <StatCard label="Total requisitions" value={total} icon={FileText} trend={totalTrend} />
      </dl>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12, marginBottom: 20 }}>
        <div style={{ background: "#fff", border: "1px solid #E2E8F0", borderRadius: 12, padding: "14px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: T.midGray, textTransform: "uppercase", letterSpacing: 0.4 }}>
              Received, last {days} days
            </div>
            <Select
              aria-label="Trend window"
              value={days}
              onChange={(e) => setDays(Number(e.target.value) as 7 | 14 | 30)}
              style={{ width: 110 }}
            >
              {WINDOW_OPTIONS.map((d) => (
                <option key={d} value={d}>{d} days</option>
              ))}
            </Select>
          </div>
          <IntakeTrendChart data={data.intakeTrend} />
        </div>

        <div style={{ background: "#fff", border: "1px solid #E2E8F0", borderRadius: 12, padding: "14px 16px" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: T.midGray, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 4 }}>
            Queue by status
          </div>
          <StatusBreakdownChart counts={data.queueByStatus} />
        </div>
      </div>

      <div style={{ fontSize: 11, fontWeight: 700, color: T.midGray, textTransform: "uppercase", letterSpacing: 0.4, marginBottom: 8 }}>
        People &amp; facilities
      </div>
      <dl style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, margin: 0 }}>
        <StatCard label="Active people" value={data.people.active} icon={Users} />
        <StatCard label="Pending invites" value={data.people.pendingInvites} icon={Mail} tone={data.people.pendingInvites > 0 ? "warning" : undefined} />
        <StatCard label="Deactivated" value={data.people.deactivated} icon={UserX} />
        {data.facilities && <StatCard label="Facilities active" value={data.facilities.active} icon={Building2} tone="success" />}
        {data.facilities && <StatCard label="Facilities total" value={data.facilities.total} icon={Building2} />}
      </dl>

      {data.facilityBreakdown && data.facilityBreakdown.length > 0 && (
        <>
          <div style={{ fontSize: 11, fontWeight: 700, color: T.midGray, textTransform: "uppercase", letterSpacing: 0.4, margin: "20px 0 8px" }}>
            Queue by facility
          </div>
          <TablePanel>
            <TableColumnHeader
              isPhone={isPhone}
              columns={FACILITY_BREAKDOWN_COLUMNS}
              labels={["Facility", "Total", "Needs attention", "Today", "Exception rate"]}
            />
            {<div className="tm-stagger">{data.facilityBreakdown.map((f, i) => (
              <div
                key={f.facilityId}
                className="tm-rise"
                style={{ ...tableRowLayout(isPhone, FACILITY_BREAKDOWN_COLUMNS), borderTop: i ? "1px solid #F1F5F9" : undefined }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: T.navy, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {f.facilityName}
                </div>
                <div style={{ fontSize: 12.5, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}>{f.total}</div>
                <div style={{ fontSize: 12.5, color: f.needsAttention > 0 ? T.warningFg : T.midGray, fontFamily: "var(--font-mono), monospace" }}>
                  {f.needsAttention}
                </div>
                <div style={{ fontSize: 12.5, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}>{f.todayIntake}</div>
                <div style={{ fontSize: 12.5, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}>
                  {f.exceptionRate === null ? "—" : `${f.exceptionRate}%`}
                </div>
              </div>
            ))}</div>}
          </TablePanel>
        </>
      )}
    </div>
  );
}
