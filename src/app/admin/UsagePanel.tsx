"use client";

// Admin → Usage: what Reducto has cost, in credits and pages read — per day,
// facility, user and requisition. TrueMed admins only (the API refuses anyone else). Reads
// the ledger in lib/usage.ts; a requisition's cost is its extraction, its
// retries and its share of the upload's split.

import { useCallback, useEffect, useRef, useState } from "react";
import { Coins, Files, FileText, Gauge, Layers, Receipt, Sparkles } from "lucide-react";
import {
  downloadUsageCsv,
  fetchAdminFacilities,
  fetchAdminUsers,
  fetchUsage,
  type AdminFacility,
  type AdminUser,
  type UsageReport,
} from "@/lib/apiClient";
import { T } from "../theme";
import { useBreakpoint } from "../useBreakpoint";
import {
  Badge,
  FilterPills,
  Select,
  StatCard,
  TableColumnHeader,
  TableEmptyState,
  TableErrorState,
  TablePanel,
  TableSkeletonRows,
  TableToolbar,
  tableRowLayout,
} from "./shared";

const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 1 });
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => dayKey(new Date(Date.now() - n * 86_400_000));
const fmtDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

type Preset = "7" | "30" | "90" | "custom";

const dateInput: React.CSSProperties = { border: "1.5px solid #CBD5E1", borderRadius: 12, padding: "8px 10px", fontSize: 12.5, fontFamily: "inherit", color: T.navy, colorScheme: "light", background: "#fff" };
const sectionTitle: React.CSSProperties = { fontSize: 13, fontWeight: 800, color: T.navy, margin: "0 0 10px" };
const num: React.CSSProperties = { fontVariantNumeric: "tabular-nums", textAlign: "right" };

type Metric = "credits" | "pages";
const METRIC_NAME: Record<Metric, string> = { credits: "Credits", pages: "Pages read" };

/**
 * Credits or pages read per day — one series at a time, so one hue and no
 * legend (the heading names it). Columns anchored to the baseline with 4px
 * rounded tops and a 2px gap; the axis is recessive, and hovering (or
 * focusing) a day shows both figures.
 */
function DailyChart({ days }: { days: UsageReport["byDay"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [metric, setMetric] = useState<Metric>("credits");
  const max = Math.max(...days.map((d) => d[metric]), 0);
  const H = 150;
  const labelled = days.length > 1 ? [0, Math.floor((days.length - 1) / 2), days.length - 1] : [0];

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 8 }}>
        <h3 style={{ ...sectionTitle, margin: 0 }}>{METRIC_NAME[metric]} per day</h3>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontSize: 11.5, color: T.midGray }}>Peak {fmt(max)}</span>
          <FilterPills options={[{ key: "credits", label: "Credits" }, { key: "pages", label: "Pages" }]} value={metric} onChange={setMetric} />
        </div>
      </div>
      <div
        role="img"
        aria-label={`${METRIC_NAME[metric]} per day from ${fmtDay(days[0]?.day ?? "")} to ${fmtDay(days[days.length - 1]?.day ?? "")}, peak ${fmt(max)}`}
        style={{ position: "relative", height: H, display: "flex", alignItems: "flex-end", gap: 2, borderBottom: "1px solid #CBD5E1" }}
        onMouseLeave={() => setHover(null)}
      >
        {days.map((d, i) => (
          <div
            key={d.day}
            // The hit target is the whole column, not just the bar.
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            tabIndex={0}
            aria-label={`${fmtDay(d.day)}: ${fmt(d.credits)} credits, ${d.pages.toLocaleString()} pages`}
            style={{ flex: 1, minWidth: 0, height: "100%", display: "flex", alignItems: "flex-end", cursor: "default", outline: "none" }}
          >
            <div
              style={{
                width: "100%",
                height: max > 0 ? `${(d[metric] / max) * 100}%` : 0,
                minHeight: d[metric] > 0 ? 2 : 0,
                background: T.blue,
                opacity: hover === null || hover === i ? 1 : 0.45,
                borderRadius: "4px 4px 0 0",
                transition: "opacity .12s",
              }}
            />
          </div>
        ))}
        {hover !== null && days[hover] && (
          <div
            style={{
              position: "absolute",
              bottom: `${max > 0 ? (days[hover][metric] / max) * 100 : 0}%`,
              left: `${((hover + 0.5) / days.length) * 100}%`,
              transform: "translate(-50%, -8px)",
              background: T.navy,
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              padding: "5px 9px",
              borderRadius: 8,
              whiteSpace: "nowrap",
              pointerEvents: "none",
            }}
          >
            {fmtDay(days[hover].day)} · {fmt(days[hover].credits)} credits · {days[hover].pages.toLocaleString()} pages
          </div>
        )}
      </div>
      <div style={{ position: "relative", height: 18, marginTop: 4 }}>
        {labelled.map((i) => (
          <span
            key={i}
            style={{
              position: "absolute",
              left: `${((i + 0.5) / days.length) * 100}%`,
              transform: i === 0 ? "translateX(0)" : i === days.length - 1 ? "translateX(-100%)" : "translateX(-50%)",
              fontSize: 11,
              color: T.midGray,
              whiteSpace: "nowrap",
            }}
          >
            {fmtDay(days[i].day)}
          </span>
        ))}
      </div>
    </div>
  );
}

const FACILITY_COLS = "minmax(0, 1.6fr) 100px 90px 110px 120px 80px";
const USER_COLS = "minmax(0, 1.6fr) minmax(0, 1fr) 100px 90px 90px 90px";
const REQ_COLS = "130px 90px minmax(0, 1.2fr) 60px 90px 90px 90px 90px";
const REQ_PAGE = 50;

export function UsagePanel({ onToast }: { onToast: (text: string, kind?: "ok" | "bad") => void }) {
  const isPhone = useBreakpoint() === "phone";
  const [preset, setPreset] = useState<Preset>("30");
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(daysAgo(0));
  const [facilityId, setFacilityId] = useState("");
  const [userId, setUserId] = useState("");
  const [facilities, setFacilities] = useState<AdminFacility[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [shownReqs, setShownReqs] = useState(REQ_PAGE);
  const [exporting, setExporting] = useState(false);
  const seq = useRef(0);

  const key = JSON.stringify({ from, to, facilityId, userId });
  const loaded = loadedFor === key;

  useEffect(() => {
    fetchAdminFacilities().then((r) => setFacilities(r.facilities)).catch(() => {});
  }, []);
  useEffect(() => {
    fetchAdminUsers(facilityId || undefined).then((r) => setUsers(r.users)).catch(() => {});
  }, [facilityId]);

  const load = useCallback(() => {
    const mine = ++seq.current;
    fetchUsage({ from, to, facilityId: facilityId || undefined, userId: userId || undefined })
      .then((r) => {
        if (mine !== seq.current) return;
        setReport(r);
        setError(null);
        setShownReqs(REQ_PAGE);
        setLoadedFor(key);
      })
      .catch((err) => {
        if (mine !== seq.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoadedFor(key);
      });
  }, [from, to, facilityId, userId, key]);
  useEffect(load, [load]);

  const pickPreset = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") {
      setFrom(daysAgo(Number(p) - 1));
      setTo(daysAgo(0));
    }
  };

  const facilityName = (id: string | null) => facilities.find((f) => f.id === id)?.name ?? (id ? "—" : "No facility");

  const handleExport = async () => {
    setExporting(true);
    try {
      await downloadUsageCsv({ from, to, facilityId: facilityId || undefined, userId: userId || undefined });
      onToast("Exported");
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "bad");
    } finally {
      setExporting(false);
    }
  };

  const t = report?.totals;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* ---- Filters: one row above everything they filter ---- */}
      <TablePanel>
        <TableToolbar>
          <FilterPills
            options={[
              { key: "7", label: "7 days" },
              { key: "30", label: "30 days" },
              { key: "90", label: "90 days" },
              { key: "custom", label: "Custom" },
            ]}
            value={preset}
            onChange={pickPreset}
          />
          {preset === "custom" && (
            <>
              <input type="date" aria-label="From date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} style={dateInput} />
              <span style={{ fontSize: 12, color: T.midGray }}>to</span>
              <input type="date" aria-label="To date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} style={dateInput} />
            </>
          )}
          <Select aria-label="Filter by facility" value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setUserId(""); }} style={{ width: 190 }}>
            <option value="">Every facility</option>
            {facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
          <Select aria-label="Filter by user" value={userId} onChange={(e) => setUserId(e.target.value)} style={{ width: 190 }}>
            <option value="">Everyone</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}
          </Select>
          <button type="button" className="tm-btn tm-btn-ghost" data-audit="usage_export" onClick={handleExport} disabled={exporting} style={{ marginLeft: "auto", fontSize: 12 }}>
            {exporting ? "Exporting…" : "Export CSV"}
          </button>
        </TableToolbar>
      </TablePanel>

      {/* First load only: a new period or filter keeps the current report on screen, dimmed, while it loads. */}
      {!loaded && !report && <TablePanel><TableSkeletonRows count={4} /></TablePanel>}
      {loaded && error && <TablePanel><TableErrorState message={error} onRetry={load} /></TablePanel>}

      {!(loaded && error) && report && t && (
        <div className={loaded ? "tm-refreshed" : "tm-refreshing"} aria-busy={!loaded} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* ---- Headline numbers ---- */}
          <div style={{ display: "grid", gridTemplateColumns: isPhone ? "1fr 1fr" : "repeat(4, minmax(0, 1fr))", gap: 12 }}>
            <StatCard label="Credits used" value={fmt(t.credits)} icon={Coins} />
            <StatCard label="Pages read" value={t.pages.toLocaleString()} icon={Files} />
            <StatCard label="Credits per page" value={t.creditsPerPage.toLocaleString(undefined, { maximumFractionDigits: 2 })} icon={Receipt} />
            <StatCard label="Requisitions" value={t.requisitions.toLocaleString()} icon={FileText} />
            <StatCard label="Credits per requisition" value={fmt(t.perRequisition)} icon={Gauge} />
            <StatCard label="Pages per requisition" value={fmt(t.pagesPerRequisition)} icon={Layers} />
            <StatCard label="Deep scan credits" value={fmt(t.deep)} icon={Sparkles} tone={t.deep > 0 ? "warning" : undefined} />
          </div>
          <div style={{ fontSize: 12, color: T.midGray, lineHeight: 1.6 }}>
            Credits: {fmt(t.split)} splitting uploads into orders · {fmt(t.extract)} extracting · {fmt(t.retry)} on retries.
            {" "}Pages read: {t.splitPages.toLocaleString()} splitting · {t.extractPages.toLocaleString()} extracting · {t.retryPages.toLocaleString()} on retries — the split reads the whole file, then each order&rsquo;s pages are read again.
            {t.unattributed > 0 && ` ${fmt(t.unattributed)} credits split files that produced no order (counted for the uploader and facility).`}
            {t.unknownCalls > 0 && ` ${t.unknownCalls} call${t.unknownCalls === 1 ? "" : "s"} did not report a credit figure.`}
            {" "}Tracking started when this feature went live; earlier usage was not recorded.
          </div>

          {t.credits === 0 && report.byRequisition.length === 0 ? (
            <TablePanel><TableEmptyState title="No Reducto usage in this period" body="Credits appear here as documents are uploaded and read." /></TablePanel>
          ) : (
            <>
              <div style={{ background: "#fff", border: "1px solid #E2E8F0", borderRadius: 14, padding: "16px 18px" }}>
                <DailyChart days={report.byDay} />
              </div>

              {/* ---- By facility ---- */}
              <div>
                <h3 style={sectionTitle}>By facility</h3>
                <TablePanel>
                  <TableColumnHeader isPhone={isPhone} columns={FACILITY_COLS} labels={["Facility", <span key="c" style={{ display: "block", textAlign: "right" }}>Credits</span>, <span key="pg" style={{ display: "block", textAlign: "right" }}>Pages</span>, <span key="r" style={{ display: "block", textAlign: "right" }}>Requisitions</span>, <span key="p" style={{ display: "block", textAlign: "right" }}>Per requisition</span>, <span key="s" style={{ display: "block", textAlign: "right" }}>Share</span>]} />
                  {<div className="tm-stagger">{report.byFacility.map((f, i) => (
                    <div key={f.facilityId ?? "none"} className="tm-rise" style={{ ...tableRowLayout(isPhone, FACILITY_COLS), borderTop: i ? "1px solid #F1F5F9" : undefined, fontSize: 13, color: T.navy }}>
                      <div style={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{facilityName(f.facilityId)}</div>
                      <div style={num}>{fmt(f.credits)}</div>
                      <div style={num}>{f.pages.toLocaleString()}</div>
                      <div style={num}>{f.requisitions}</div>
                      <div style={num}>{fmt(f.perRequisition)}</div>
                      <div style={{ ...num, color: T.midGray }}>{t.credits ? `${Math.round((f.credits / t.credits) * 100)}%` : "—"}</div>
                    </div>
                  ))}</div>}
                </TablePanel>
              </div>

              {/* ---- By user ---- */}
              <div>
                <h3 style={sectionTitle}>By user</h3>
                <TablePanel>
                  <TableColumnHeader isPhone={isPhone} columns={USER_COLS} labels={["User", "Facility", <span key="c" style={{ display: "block", textAlign: "right" }}>Credits</span>, <span key="pg" style={{ display: "block", textAlign: "right" }}>Pages</span>, <span key="u" style={{ display: "block", textAlign: "right" }}>Uploads</span>, <span key="r" style={{ display: "block", textAlign: "right" }}>Retries</span>]} />
                  {<div className="tm-stagger">{report.byUser.map((u, i) => (
                    <div key={u.userId ?? `none-${i}`} className="tm-rise" style={{ ...tableRowLayout(isPhone, USER_COLS), borderTop: i ? "1px solid #F1F5F9" : undefined, fontSize: 13, color: T.navy }}>
                      <div style={{ fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.userEmail ?? "Unknown"}</div>
                      <div style={{ color: T.midGray, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{facilityName(u.facilityId)}</div>
                      <div style={num}>{fmt(u.credits)}</div>
                      <div style={num}>{u.pages.toLocaleString()}</div>
                      <div style={num}>{u.uploads}</div>
                      <div style={num}>{u.retries}</div>
                    </div>
                  ))}</div>}
                </TablePanel>
              </div>

              {/* ---- By requisition ---- */}
              <div>
                <h3 style={sectionTitle}>By requisition</h3>
                <TablePanel>
                  <TableColumnHeader
                    isPhone={isPhone}
                    columns={REQ_COLS}
                    labels={["Order", "Date", "Uploaded by", <span key="p" style={{ display: "block", textAlign: "right" }} title="Pages read for this order: its extraction plus any retries">Pages</span>, <span key="s" style={{ display: "block", textAlign: "right" }}>Split share</span>, <span key="e" style={{ display: "block", textAlign: "right" }}>Extract</span>, <span key="r" style={{ display: "block", textAlign: "right" }}>Retries</span>, <span key="t" style={{ display: "block", textAlign: "right" }}>Total</span>]}
                  />
                  <div className="tm-stagger">{report.byRequisition.slice(0, shownReqs).map((r, i) => (
                    <div key={r.requisitionId} className="tm-rise" style={{ ...tableRowLayout(isPhone, REQ_COLS), borderTop: i ? "1px solid #F1F5F9" : undefined, fontSize: 13, color: T.navy }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                        {r.requisitionNumber ? (
                          <a href={`/orders/${encodeURIComponent(r.requisitionNumber)}`} style={{ color: T.blue, fontWeight: 700, textDecoration: "none", fontFamily: "var(--font-mono), monospace", fontSize: 12.5 }}>{r.requisitionNumber}</a>
                        ) : (
                          <span style={{ color: T.midGray }}>Deleted</span>
                        )}
                        {r.deep && <Badge tone="warning">Deep</Badge>}
                      </div>
                      <div style={{ color: T.midGray, fontSize: 12 }}>{fmtDay(r.at.slice(0, 10))}</div>
                      <div style={{ color: T.midGray, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.userEmail ?? "—"}</div>
                      <div style={num}>{r.pages ?? "—"}</div>
                      <div style={num}>{fmt(r.splitShare)}</div>
                      <div style={num}>{fmt(r.extract)}</div>
                      <div style={num} title={r.retries ? `${r.retries} retr${r.retries === 1 ? "y" : "ies"}` : undefined}>{r.retries ? fmt(r.retry) : "—"}</div>
                      <div style={{ ...num, fontWeight: 800 }}>{fmt(r.total)}</div>
                    </div>
                  ))}</div>
                </TablePanel>
                {report.byRequisition.length > shownReqs && (
                  <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
                    <button type="button" className="tm-btn tm-btn-ghost" onClick={() => setShownReqs((n) => n + REQ_PAGE)}>
                      Show more ({report.byRequisition.length - shownReqs} left)
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
