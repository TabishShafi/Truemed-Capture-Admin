"use client";

// One audit entry on a page of its own — the audit log's detail view, in place
// of the old modal. Everything the row knows, grouped into who / when & where /
// what / result, the record's state at that moment, and the actions either
// side of it in the same session, each one a link to its own page.

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Shield } from "lucide-react";
import { fetchAuditEntry, type AuditLogEntry } from "@/lib/apiClient";
import { UI_EVENTS } from "@/lib/auditEvents";
import { T } from "../theme";
import { useBreakpoint } from "../useBreakpoint";
import { Badge, TableErrorState, TableSkeletonRows } from "./shared";
import {
  DENIAL_REASON_LABEL,
  OUTCOME_LABEL,
  OUTCOME_TONE,
  ROLE_LABEL,
  controlLabel,
  describeEntry,
  deviceLabel,
  fieldLabel,
  fmtAbsolute,
  fmtClock,
  fmtRelative,
} from "./auditLabels";

const label: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: T.midGray, textTransform: "uppercase", letterSpacing: 0.4 };
const value: React.CSSProperties = { fontSize: 13.5, color: T.navy, wordBreak: "break-word" };
const link: React.CSSProperties = { background: "none", border: "none", padding: 0, color: T.blue, fontWeight: 700, fontSize: 13, cursor: "pointer", fontFamily: "inherit", textAlign: "left" };
const card: React.CSSProperties = { background: "#fff", border: "1px solid #E2E8F0", borderRadius: 14, padding: "16px 18px" };

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={card}>
      <h3 style={{ ...label, margin: "0 0 12px", fontSize: 11.5 }}>{title}</h3>
      {children}
    </section>
  );
}

/** Label/value rows; a row whose value is null is left out rather than shown as a dash. */
function Facts({ rows }: { rows: { label: string; value: React.ReactNode | null | undefined }[] }) {
  const shown = rows.filter((r) => r.value !== null && r.value !== undefined && r.value !== "");
  if (shown.length === 0) return <div style={{ fontSize: 13, color: T.midGray }}>Nothing recorded.</div>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "130px 1fr", rowGap: 10, columnGap: 12, alignItems: "baseline" }}>
      {shown.map((r) => (
        <div key={r.label} style={{ display: "contents" }}>
          <div style={label}>{r.label}</div>
          <div style={value}>{r.value}</div>
        </div>
      ))}
    </div>
  );
}

/**
 * What the requisition looked like at the moment of the action — counts and
 * field names only, never values (see migration 0025 and AccessDetails).
 * Absent rather than empty when there is nothing to say.
 */
function RecordState({ details }: { details: AuditLogEntry["details"] }) {
  if (!details) return null;
  const f = details.fields;
  const stats: { label: string; value: string }[] = [];
  if (f) {
    stats.push({ label: "Fields", value: String(f.total) });
    stats.push({ label: "Auto-verified", value: `${f.matched} of ${f.total}` });
    stats.push({ label: "Needed review", value: String(f.conflicts) });
    stats.push({ label: "Resolved", value: `${f.resolved} of ${f.total}` });
  }
  if (details.pages !== undefined) stats.push({ label: "Pages", value: String(details.pages) });
  if (details.credits !== undefined) stats.push({ label: "Extraction credits", value: details.credits.toLocaleString(undefined, { maximumFractionDigits: 1 }) });
  if (details.status) stats.push({ label: "Status", value: details.status });
  if (details.documentConfidence) stats.push({ label: "Confidence", value: details.documentConfidence });
  if (details.filesRemoved) stats.push({ label: "Deleted", value: details.filesRemoved.join(", ") || "nothing" });
  if (details.filesKept?.length) stats.push({ label: "Kept", value: details.filesKept.join(", ") });
  if (details.retentionDays !== undefined) stats.push({ label: "Retention", value: `${details.retentionDays} days after sending` });

  const n = details.fieldNames;
  const lists: { label: string; names: string[] }[] = [];
  if (details.field) lists.push({ label: "Field", names: [details.field] });
  if (n) {
    lists.push({ label: "Needed review", names: n.review });
    lists.push({ label: "Resolved by a person", names: n.resolved });
    lists.push({ label: "Found", names: n.found });
    lists.push({ label: "Not on document", names: n.empty });
  }
  if (stats.length === 0 && lists.every((l) => l.names.length === 0)) return null;

  return (
    <Card title="Record at this moment">
      {lists.filter((l) => l.names.length > 0).map((l) => (
        <div key={l.label} style={{ display: "flex", gap: 10, alignItems: "baseline", fontSize: 12.5, lineHeight: 1.5, marginBottom: 6 }}>
          <span style={{ ...label, whiteSpace: "nowrap", flexShrink: 0, width: 160 }}>{l.label}</span>
          <span style={{ color: T.navy }}>{l.names.map(fieldLabel).join(", ")}</span>
        </div>
      ))}
      {stats.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 10, marginTop: lists.some((l) => l.names.length) ? 10 : 0 }}>
          {stats.map((s) => (
            <div key={s.label} style={{ background: T.lightGray, border: "1px solid #E2E8F0", borderRadius: 10, padding: "8px 10px" }}>
              <div style={{ ...label, fontSize: 10 }}>{s.label}</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: T.navy, marginTop: 2 }}>{s.value}</div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function AuditEntryPage({
  id,
  facilityId,
  facilityName,
  onBack,
  onOpenEntry,
  onFilterSession,
  onFilterUser,
  onFilterRequisition,
}: {
  id: string;
  /** The facility the list is scoped to (super_admin); the detail read uses the same scope. */
  facilityId?: string;
  facilityName: (facilityId: string | null) => string;
  onBack: () => void;
  onOpenEntry: (id: string) => void;
  onFilterSession: (sessionId: string) => void;
  onFilterUser: (userId: string) => void;
  onFilterRequisition: (number: string) => void;
}) {
  const isPhone = useBreakpoint() === "phone";
  const [data, setData] = useState<{ entry: AuditLogEntry; timeline: AuditLogEntry[] } | null>(null);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    let live = true;
    fetchAuditEntry(id, facilityId)
      .then((d) => { if (live) { setData(d); setError(null); setLoadedId(id); } })
      .catch((err) => { if (live) { setError(err instanceof Error ? err.message : String(err)); setLoadedId(id); } });
    return () => { live = false; };
  }, [id, facilityId]);
  useEffect(load, [load]);
  // A new entry (a timeline click) starts at the top, like a new page would.
  // Braces, not an expression: newer browsers return a Promise from scrollTo,
  // and an effect may only return a clean-up function.
  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, [id]);

  const back = (
    <button type="button" onClick={onBack} className="tm-btn tm-btn-ghost" style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, marginBottom: 14 }}>
      <ArrowLeft size={14} /> Audit log
    </button>
  );

  if (loadedId !== id) return <div>{back}<TableSkeletonRows count={4} /></div>;
  if (error || !data) return <div>{back}<TableErrorState message={error ?? "Not found"} onRetry={load} /></div>;

  const e = data.entry;
  const ui = e.details?.ui;
  const device = deviceLabel(e.userAgent);
  const cols = isPhone ? "1fr" : "1fr 1fr";

  return (
    <div>
      {back}

      {/* ---- Title ---- */}
      <div style={{ ...card, marginBottom: 14, display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {e.action === "permission_denied" || e.action === "cross_facility_view" ? <Shield size={18} color={T.midGray} /> : null}
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: T.navy }}>{describeEntry(e)}</h2>
          <Badge tone={OUTCOME_TONE[e.outcome]}>{OUTCOME_LABEL[e.outcome]}</Badge>
          <Badge tone="neutral">{e.source === "client" ? "Browser action" : "Server request"}</Badge>
        </div>
        <div style={{ fontSize: 13, color: T.midGray }}>
          {e.userEmail ?? "Unknown person"} · {fmtAbsolute(e.at)} ({fmtRelative(e.at)})
          {e.durationMs !== null ? ` · took ${e.durationMs} ms` : ""}
        </div>
        {e.outcome !== "success" && e.error && (
          <div role="alert" style={{ marginTop: 4, background: e.outcome === "denied" ? "#FEF3E2" : "#FEE2E2", color: e.outcome === "denied" ? "#92600A" : "#991B1B", borderRadius: 10, padding: "8px 12px", fontSize: 13, fontWeight: 600 }}>
            {e.error}
          </div>
        )}
      </div>

      {/* ---- Facts ---- */}
      <div style={{ display: "grid", gridTemplateColumns: cols, gap: 14, marginBottom: 14 }}>
        <Card title="Who">
          <Facts
            rows={[
              {
                label: "Person",
                value: e.userEmail ? (
                  <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
                    <span>{e.userEmail}</span>
                    {e.userId && <button type="button" style={link} onClick={() => onFilterUser(e.userId!)}>All activity by this person →</button>}
                  </span>
                ) : null,
              },
              { label: "Role at the time", value: e.actorRole ? ROLE_LABEL[e.actorRole] ?? e.actorRole : null },
              { label: "Facility", value: facilityName(e.facilityId) },
            ]}
          />
        </Card>

        <Card title="When & where">
          <Facts
            rows={[
              { label: "Time", value: fmtAbsolute(e.at) },
              {
                label: "Session",
                value: e.sessionId ? (
                  <button type="button" style={link} onClick={() => onFilterSession(e.sessionId!)}>
                    {e.sessionId.slice(0, 8)}… — whole session →
                  </button>
                ) : null,
              },
              { label: "IP address", value: e.ipAddress ?? "Not recorded" },
              {
                label: "Device",
                value: e.userAgent ? (
                  <span style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
                    {device && <span>{device}</span>}
                    <span style={{ fontSize: 11.5, color: T.midGray }}>{e.userAgent}</span>
                  </span>
                ) : null,
              },
            ]}
          />
        </Card>

        <Card title="What">
          <Facts
            rows={[
              { label: "Action", value: describeEntry(e) },
              { label: "Browser event", value: e.event ? `${UI_EVENTS[e.event as keyof typeof UI_EVENTS] ?? e.event} (${e.event})` : null },
              { label: "Control", value: ui?.target ? controlLabel(ui.target) : null },
              { label: "Field", value: ui?.field ? fieldLabel(ui.field) : e.details?.field ? fieldLabel(e.details.field) : null },
              { label: "How", value: ui?.via ?? null },
              { label: "Request", value: e.method && e.route ? <code style={{ fontSize: 12.5 }}>{e.method} {e.route}</code> : null },
              {
                label: "Requisition",
                value: e.requisitionNumber ? (
                  <button type="button" style={link} onClick={() => onFilterRequisition(e.requisitionNumber!)}>
                    {e.requisitionNumber} — everything on this order →
                  </button>
                ) : null,
              },
              { label: "Target person", value: e.targetEmail },
              { label: "Batch", value: e.batchId ? e.batchId.slice(0, 8) : null },
            ]}
          />
        </Card>

        <Card title="Result">
          <Facts
            rows={[
              { label: "Outcome", value: <Badge tone={OUTCOME_TONE[e.outcome]}>{OUTCOME_LABEL[e.outcome]}</Badge> },
              { label: "HTTP status", value: e.httpStatus !== null ? String(e.httpStatus) : null },
              { label: "Reason", value: e.details?.reason ? DENIAL_REASON_LABEL[e.details.reason] : null },
              { label: "Error", value: e.error },
              { label: "Duration", value: e.durationMs !== null ? `${e.durationMs} ms` : null },
            ]}
          />
        </Card>
      </div>

      <div style={{ marginBottom: 14 }}>
        <RecordState details={e.details} />
      </div>

      {/* ---- Timeline ---- */}
      <Card title={e.sessionId ? "Before and after, in this session" : "Before and after, by this person"}>
        <ol style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {data.timeline.map((t) => {
            const current = t.id === e.id;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => !current && onOpenEntry(t.id)}
                  aria-current={current ? "true" : undefined}
                  style={{
                    display: "grid",
                    gridTemplateColumns: isPhone ? "70px 1fr" : "80px 1fr auto",
                    gap: 12,
                    alignItems: "center",
                    width: "100%",
                    textAlign: "left",
                    padding: "8px 10px",
                    border: "none",
                    borderLeft: `3px solid ${current ? T.blue : "transparent"}`,
                    borderRadius: 8,
                    background: current ? "#EFF6FF" : "transparent",
                    cursor: current ? "default" : "pointer",
                    fontFamily: "inherit",
                  }}
                >
                  <span style={{ fontSize: 12, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}>{fmtClock(t.at)}</span>
                  <span style={{ fontSize: 13, color: T.navy, fontWeight: current ? 800 : 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {describeEntry(t)}
                    {t.requisitionNumber ? <span style={{ color: T.midGray, fontWeight: 500 }}> · {t.requisitionNumber}</span> : null}
                  </span>
                  {!isPhone && (t.outcome === "success" ? <span style={{ fontSize: 11, color: T.midGray }}>{t.source === "client" ? "browser" : "server"}</span> : <Badge tone={OUTCOME_TONE[t.outcome]}>{OUTCOME_LABEL[t.outcome]}</Badge>)}
                </button>
              </li>
            );
          })}
        </ol>
      </Card>
    </div>
  );
}
