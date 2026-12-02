"use client";

// The two Overview charts. Split out from shared.tsx because this file pulls
// in a different import surface (recharts) than everything else admin shares
// — isolating it means a reviewer looking at shared.tsx never has to think
// about chart internals, and vice versa.

import { AreaChart, Area, BarChart, Bar, Cell, LabelList, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { T } from "../theme";
import type { RequisitionStatus } from "@/lib/types";

// Status dot colours, as the capture app's queue shows them.
const STATUS_DOT: Record<string, string> = { auto: T.green, review: T.amber, exception: T.red, processing: T.blue, sent: "#0369A1" };

const AXIS_STYLE = { fontSize: 11, fontFamily: "var(--font-sans), 'Plus Jakarta Sans', sans-serif", fill: T.midGray };

/**
 * 7-day intake trend. Filled area, one line — this isn't a multi-series
 * comparison, so a legend or multiple colors would be noise, not information.
 */
export function IntakeTrendChart({ data }: { data: { date: string; count: number }[] }) {
  const formatted = data.map((d) => ({
    ...d,
    // "09/03" rather than the full ISO date — this axis has 7 ticks in a
    // ~280px-tall card, there's no room for a year nobody needs to see anyway.
    label: `${d.date.slice(5, 7)}/${d.date.slice(8, 10)}`,
  }));

  return (
    <ResponsiveContainer width="100%" height={180}>
      <AreaChart data={formatted} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
        <defs>
          <linearGradient id="tm-intake-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={T.blue} stopOpacity={0.28} />
            <stop offset="100%" stopColor={T.blue} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="#F1F5F9" />
        <XAxis dataKey="label" tick={AXIS_STYLE} axisLine={false} tickLine={false} />
        <YAxis allowDecimals={false} tick={AXIS_STYLE} axisLine={false} tickLine={false} width={28} />
        <Tooltip
          formatter={(value) => [`${value}`, "Received"]}
          contentStyle={{
            background: T.navy,
            border: "none",
            borderRadius: 10,
            fontSize: 12,
            fontFamily: "var(--font-sans), 'Plus Jakarta Sans', sans-serif",
          }}
          labelStyle={{ color: "rgba(255,255,255,.7)" }}
          itemStyle={{ color: "#fff" }}
        />
        <Area type="monotone" dataKey="count" stroke={T.blue} strokeWidth={2} fill="url(#tm-intake-fill)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

const STATUS_LABEL: Record<RequisitionStatus, string> = {
  processing: "Processing",
  auto: "Ready",
  review: "Needs review",
  exception: "Failed",
  sent: "Sent",
};

/**
 * Queue-by-status as a horizontal bar, replacing the plain-text list —
 * clearer than a donut for comparing 5 categories where some are near zero,
 * and prints the count at each bar's end rather than relying on relative
 * area. Colors come from STATUS_DOT above (read-only
 * import) rather than a fourth independent mapping of the same 5 statuses.
 */
export function StatusBreakdownChart({ counts }: { counts: Record<RequisitionStatus, number> }) {
  const data = (Object.keys(STATUS_LABEL) as RequisitionStatus[]).map((status) => ({
    status,
    label: STATUS_LABEL[status],
    count: counts[status] ?? 0,
    color: STATUS_DOT[status] ?? T.midGray,
  }));

  return (
    <ResponsiveContainer width="100%" height={180}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 30, left: 0, bottom: 0 }}>
        <XAxis type="number" allowDecimals={false} hide />
        <YAxis
          type="category"
          dataKey="label"
          tick={AXIS_STYLE}
          axisLine={false}
          tickLine={false}
          width={90}
        />
        <Tooltip
          cursor={{ fill: "rgba(25,31,43,.04)" }}
          contentStyle={{
            background: T.navy,
            border: "none",
            borderRadius: 10,
            fontSize: 12,
            fontFamily: "var(--font-sans), 'Plus Jakarta Sans', sans-serif",
          }}
          labelStyle={{ color: "rgba(255,255,255,.7)" }}
          itemStyle={{ color: "#fff" }}
          formatter={(value) => [`${value}`, "Requisitions"]}
        />
        <Bar dataKey="count" radius={[0, 4, 4, 0]} maxBarSize={18} minPointSize={3}>
          {data.map((d) => (
            <Cell key={d.status} fill={d.color} />
          ))}
          <LabelList
            dataKey="count"
            position="right"
            style={{ fill: T.midGray, fontSize: 11, fontWeight: 700, fontFamily: "var(--font-mono), monospace" }}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
