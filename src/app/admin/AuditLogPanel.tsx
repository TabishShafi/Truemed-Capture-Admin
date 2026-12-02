"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Shield, X } from "lucide-react";
import {
  fetchAuditLog,
  fetchAuditSessions,
  fetchAdminFacilities,
  fetchAdminUsers,
  downloadAuditLogCsv,
  type AuditLogEntry,
  type AuditSession,
  type AdminFacility,
  type AdminUser,
  type CurrentUser,
  type AuditOutcomeFilter,
} from "@/lib/apiClient";
import type { AccessAction } from "@/lib/accessLog";
import { T } from "../theme";
import { useBreakpoint } from "../useBreakpoint";
import { activate } from "../queue/shared";
import { AuditEntryPage } from "./AuditEntryPage";
import { withViewTransition } from "../viewTransition";
import {
  ACTION_GROUPS,
  ACTION_LABEL,
  DENIAL_REASON_LABEL,
  OUTCOME_LABEL,
  OUTCOME_TONE,
  describeEntry,
  fmtAbsolute,
  fmtRelative,
  fmtShort,
} from "./auditLabels";
import {
  Badge,
  Select,
  FilterPills,
  TablePanel,
  TableToolbar,
  TableColumnHeader,
  TableSkeletonRows,
  TableErrorState,
  TableEmptyState,
  tableRowLayout,
  type BadgeTone,
} from "./shared";

/** [Time] [Actor] [Action] [Result] [Target] [Facility]? — mirrors USERS_COLUMNS's own convention. */
const AUDIT_COLUMNS = "130px minmax(0, 1fr) minmax(0, 1.4fr) 96px minmax(0, 0.8fr)";
const AUDIT_COLUMNS_WITH_FACILITY = "130px minmax(0, 1fr) minmax(0, 1.4fr) 96px minmax(0, 0.8fr) 130px";

/** How long entries are kept — the database's daily job (migration 0050) deletes anything older. */
const RETENTION_DAYS = 30;

/** The entry open on its own page, from `?entry=<id>` — so it can be linked, bookmarked and reached with Back. */
function entryFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("entry");
}

/** [Actor] [Started] [Ended] [Duration] [Events] */
const SESSION_COLUMNS = "1fr 150px 190px 90px 80px";

function fmtDuration(startIso: string, endIso: string): string {
  const ms = Math.max(0, new Date(endIso).getTime() - new Date(startIso).getTime());
  const min = Math.round(ms / 60_000);
  if (min < 1) return "<1m";
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  return `${hr}h ${String(min % 60).padStart(2, "0")}m`;
}

/**
 * Judgment-call thresholds, not a documented SLA — same status as
 * exceptionRateTone in FacilitiesPanel.tsx, which this mirrors. A session's
 * event_count spans everything from sign-in to sign-out (or "still active"),
 * so a very high count over that whole span is the closest thing to an
 * unusual-activity signal this app has without building a real alerting
 * pipeline: someone reading far more of the queue than a normal sitting
 * would, in one session. Visual only — this flags, it does not notify
 * anyone, and the numbers below are a starting point, not a measured
 * baseline.
 */
function activityTone(eventCount: number): BadgeTone {
  if (eventCount > 400) return "danger";
  if (eventCount > 150) return "warning";
  return "neutral";
}

/** "Today" / "Yesterday" / a real date — the header a run of rows sits under, so a long list has somewhere to anchor a scan instead of reading as one undifferentiated stream. */
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const days = Math.floor((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/** Reads that happen constantly just by using the app — dimmed in the list so a
    genuine change (approve, delete, role change, sign-in) doesn't have to compete
    visually with "opened the queue" for the tenth time this hour. */
const ROUTINE_READS = new Set<AccessAction>(["view", "view_document", "list", "request", "ui_event"]);

const dateInputStyle: React.CSSProperties = {
  border: "1.5px solid #CBD5E1", borderRadius: 12, padding: "8px 10px", fontSize: 12.5,
  fontFamily: "inherit", color: T.navy, colorScheme: "light", background: "#fff",
};

/** The × inside a filter badge — a real button, so it is reachable and named for a screen reader. */
const clearButton: React.CSSProperties = { background: "none", border: "none", padding: 0, margin: 0, cursor: "pointer", color: "inherit", display: "inline-flex", lineHeight: 0 };

export function AuditLogPanel({ me, onToast }: { me: CurrentUser; onToast: (text: string, kind?: "ok" | "bad") => void }) {
  const isPhone = useBreakpoint() === "phone";
  const showFacility = me.role === "super_admin";
  const [exporting, setExporting] = useState(false);

  const [view, setView] = useState<"activity" | "sessions">("activity");

  // Shared across both views.
  const [facilityId, setFacilityId] = useState("");
  const [facilities, setFacilities] = useState<AdminFacility[]>([]);
  const [userId, setUserId] = useState("");
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  /** Set by clicking a Sessions row — always pairs with switching to Activity. */
  const [sessionId, setSessionId] = useState("");

  /** A dropdown that failed to populate — kept apart from the log's own error so one never hides the other. */
  const [filterError, setFilterError] = useState<string | null>(null);

  // Activity-only.
  const [action, setAction] = useState<AccessAction | "">("");
  const [outcome, setOutcome] = useState<AuditOutcomeFilter | "">("");
  const [source, setSource] = useState<"server" | "client" | "">("");
  const [requisitionNumber, setRequisitionNumber] = useState("");
  const [requisitionInput, setRequisitionInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Sessions-only.
  const [sessError, setSessError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<AuditSession[]>([]);
  const [sessNextCursor, setSessNextCursor] = useState<string | null>(null);
  const [sessLoadingMore, setSessLoadingMore] = useState(false);

  /**
   * "Loaded" is derived, not flagged: each list remembers WHICH filter its
   * rows answer, and is loaded when that matches the current one. A filter
   * change therefore shows the skeleton without any setState in the effect
   * that fires the fetch, and a slow answer to an old filter — checked
   * against the sequence counter — is dropped rather than shown as current.
   */
  const activityKey = JSON.stringify({ action, outcome, source, facilityId, userId, sessionId, requisitionNumber, from, to });
  const sessionsKey = JSON.stringify({ facilityId, userId, from, to });
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [sessLoadedFor, setSessLoadedFor] = useState<string | null>(null);
  const loaded = loadedFor === activityKey;
  const sessLoaded = sessLoadedFor === sessionsKey;
  const activitySeq = useRef(0);
  const sessionsSeq = useRef(0);

  /** The entry open on its own page, or none — mirrored in the URL (`?entry=`). */
  const [openEntryId, setOpenEntryId] = useState<string | null>(null);
  useEffect(() => {
    // After hydration (the server render has no URL to read), and on Back/Forward.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the URL once the page exists
    setOpenEntryId(entryFromUrl());
    const onPop = () => setOpenEntryId(entryFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const openEntry = (id: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("entry", id);
    window.history.pushState(null, "", url);
    withViewTransition(() => setOpenEntryId(id));
  };
  const closeEntry = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete("entry");
    window.history.pushState(null, "", url);
    withViewTransition(() => setOpenEntryId(null));
  };

  /** Which batch ids are expanded into their individual rows — see the batchId grouping in the Activity list below. */
  const [expandedBatches, setExpandedBatches] = useState<Set<string>>(new Set());
  const toggleBatch = (id: string) =>
    setExpandedBatches((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Both of these only populate FILTER dropdowns, so a failure is not worth
  // an error state of its own — the log itself still loads and renders, just
  // with a facility/user picker that has nothing in it. What they must not do
  // is throw into the void: without these catches an expired session turned
  // opening this tab into two unhandled promise rejections and no visible
  // explanation, which is how a signed-out session looked like a broken page.
  useEffect(() => {
    if (showFacility && facilities.length === 0) {
      fetchAdminFacilities()
        .then((r) => setFacilities(r.facilities))
        .catch((err) => setFilterError(err instanceof Error ? err.message : String(err)));
    }
  }, [showFacility, facilities.length]);

  // Re-scoped to the selected facility (super_admin) or the caller's own
  // (facility_admin, regardless of what's passed — see /api/admin/users).
  // The user filter itself is reset where the facility is picked (the
  // select's onChange), not here: an effect that sets state is a render for nothing.
  useEffect(() => {
    fetchAdminUsers(facilityId || undefined)
      .then((r) => setUsers(r.users))
      .catch((err) => setFilterError(err instanceof Error ? err.message : String(err)));
  }, [facilityId]);

  const loadActivity = useCallback(() => {
    const mine = ++activitySeq.current;
    const key = activityKey;
    fetchAuditLog({
      action: action || undefined,
      outcome: outcome || undefined,
      source: source || undefined,
      facilityId: facilityId || undefined,
      userId: userId || undefined,
      sessionId: sessionId || undefined,
      requisitionNumber: requisitionNumber || undefined,
      from: from || undefined,
      to: to || undefined,
    })
      .then((page) => {
        if (mine !== activitySeq.current) return;
        setEntries(page.entries);
        setNextCursor(page.nextCursor);
        setError(null);
        setLoadedFor(key);
      })
      .catch((err) => {
        if (mine !== activitySeq.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoadedFor(key);
      });
  }, [action, outcome, source, facilityId, userId, sessionId, requisitionNumber, from, to, activityKey]);

  // Re-fetches from the start whenever a filter changes — a stale cursor from
  // a different filter would silently mix two different queries' pages.
  //
  // NOT gated on `view`: both views load in parallel regardless of which one
  // is on screen, so switching tabs never shows a needless loading flash for
  // data that's already there.
  useEffect(loadActivity, [loadActivity]);

  const loadMoreActivity = () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    fetchAuditLog({
      action: action || undefined,
      outcome: outcome || undefined,
      source: source || undefined,
      facilityId: facilityId || undefined,
      userId: userId || undefined,
      sessionId: sessionId || undefined,
      requisitionNumber: requisitionNumber || undefined,
      from: from || undefined,
      to: to || undefined,
      cursor: nextCursor,
    })
      .then((page) => {
        setEntries((prev) => [...prev, ...page.entries]);
        setNextCursor(page.nextCursor);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoadingMore(false));
  };

  const loadSessions = useCallback(() => {
    const mine = ++sessionsSeq.current;
    const key = sessionsKey;
    fetchAuditSessions({ facilityId: facilityId || undefined, userId: userId || undefined, from: from || undefined, to: to || undefined })
      .then((page) => {
        if (mine !== sessionsSeq.current) return;
        setSessions(page.sessions);
        setSessNextCursor(page.nextCursor);
        setSessError(null);
        setSessLoadedFor(key);
      })
      .catch((err) => {
        if (mine !== sessionsSeq.current) return;
        setSessError(err instanceof Error ? err.message : String(err));
        setSessLoadedFor(key);
      });
  }, [facilityId, userId, from, to, sessionsKey]);

  // Same reasoning as loadActivity's effect above — not gated on `view`.
  useEffect(loadSessions, [loadSessions]);

  const loadMoreSessions = () => {
    if (!sessNextCursor) return;
    setSessLoadingMore(true);
    fetchAuditSessions({ facilityId: facilityId || undefined, userId: userId || undefined, from: from || undefined, to: to || undefined, cursor: sessNextCursor })
      .then((page) => {
        setSessions((prev) => [...prev, ...page.sessions]);
        setSessNextCursor(page.nextCursor);
      })
      .catch((err) => setSessError(err instanceof Error ? err.message : String(err)))
      .finally(() => setSessLoadingMore(false));
  };

  /** A session row's own "show me everything in this sitting" drill-down. */
  const openSession = (id: string) => {
    setSessionId(id);
    setAction("");
    setRequisitionNumber("");
    setRequisitionInput("");
    setView("activity");
  };

  /** A requisition target's own "show me everything on this order" drill-down —
      a clean slate rather than layering onto whatever else was filtered, so
      the result is genuinely the full history, not a partial one that looks complete. */
  const openRequisition = (number: string) => {
    setAction("");
    setSessionId("");
    setRequisitionNumber(number);
    setRequisitionInput(number);
  };

  /** Same filters the Activity list is already showing — an export is a download of what's on screen, not a separate query the person has to re-specify. */
  const handleExport = async () => {
    setExporting(true);
    try {
      const { truncated } = await downloadAuditLogCsv({
        action: action || undefined,
        outcome: outcome || undefined,
        source: source || undefined,
        facilityId: facilityId || undefined,
        userId: userId || undefined,
        sessionId: sessionId || undefined,
        requisitionNumber: requisitionNumber || undefined,
        from: from || undefined,
        to: to || undefined,
      });
      if (truncated) {
        onToast("Export limited to the most recent 10,000 matching rows — narrow the date range for a complete export.", "bad");
      } else {
        onToast("Exported");
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "bad");
    } finally {
      setExporting(false);
    }
  };

  const columns = showFacility ? AUDIT_COLUMNS_WITH_FACILITY : AUDIT_COLUMNS;
  const anyFilter = Boolean(action || outcome || source || facilityId || userId || sessionId || requisitionNumber || from || to);
  const clearFilters = () => {
    setAction("");
    setOutcome("");
    setSource("");
    setFacilityId("");
    setUserId("");
    setSessionId("");
    setRequisitionNumber("");
    setRequisitionInput("");
    setFrom("");
    setTo("");
  };

  const facilityName = (id: string | null) => facilities.find((f) => f.id === id)?.name ?? (id ? "—" : "System-wide");

  if (openEntryId) {
    return (
      <AuditEntryPage
        id={openEntryId}
        facilityId={facilityId || undefined}
        facilityName={facilityName}
        onBack={closeEntry}
        onOpenEntry={openEntry}
        onFilterSession={(id) => { closeEntry(); openSession(id); }}
        onFilterUser={(id) => { closeEntry(); setView("activity"); setSessionId(""); setUserId(id); }}
        onFilterRequisition={(n) => { closeEntry(); setView("activity"); openRequisition(n); }}
      />
    );
  }

  return (
    <div>
      <div style={{ marginBottom: 12, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        {/* No counts: the only number available is "rows loaded so far", which
            reads as a total and is not one. */}
        <FilterPills
          options={[
            { key: "activity", label: "Activity" },
            { key: "sessions", label: "Sessions" },
          ]}
          value={view}
          onChange={(v) => withViewTransition(() => setView(v), { soft: true })}
        />
        <span style={{ fontSize: 12, color: T.midGray }}>
          Every request and tracked action, with its result. Entries are kept for {RETENTION_DAYS} days.
        </span>
      </div>

      <TablePanel>
        <TableToolbar>
          {view === "activity" && (
            <Select
              aria-label="Filter by action"
              value={action}
              onChange={(e) => setAction(e.target.value as AccessAction | "")}
              style={{ width: 200 }}
            >
              <option value="">All actions</option>
              {ACTION_GROUPS.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.actions.map((a) => (
                    <option key={a} value={a}>{ACTION_LABEL[a]}</option>
                  ))}
                </optgroup>
              ))}
            </Select>
          )}
          {view === "activity" && (
            <Select aria-label="Filter by result" value={outcome} onChange={(e) => setOutcome(e.target.value as AuditOutcomeFilter | "")} style={{ width: 170 }}>
              <option value="">Any result</option>
              <option value="problems">Failed or denied</option>
              <option value="failed">Failed</option>
              <option value="denied">Denied</option>
              <option value="success">Succeeded</option>
            </Select>
          )}
          {view === "activity" && (
            <Select aria-label="Filter by source" value={source} onChange={(e) => setSource(e.target.value as "server" | "client" | "")} style={{ width: 170 }}>
              <option value="">Server and browser</option>
              <option value="server">Server requests</option>
              <option value="client">Browser actions</option>
            </Select>
          )}

          {showFacility && (
            // Changing facility also clears the user filter: the user list is
            // re-scoped to the new facility and the old id would match nobody in it.
            <Select aria-label="Filter by facility" value={facilityId} onChange={(e) => { setFacilityId(e.target.value); setUserId(""); }} style={{ width: 190 }}>
              <option value="">Every facility</option>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </Select>
          )}

          <Select aria-label="Filter by user" value={userId} onChange={(e) => setUserId(e.target.value)} style={{ width: 190 }}>
            <option value="">Everyone</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>{u.email}</option>
            ))}
          </Select>

          {view === "activity" && (
            <form
              onSubmit={(e) => { e.preventDefault(); setRequisitionNumber(requisitionInput.trim()); }}
              style={{ display: "flex", alignItems: "center" }}
            >
              <input
                aria-label="Filter by requisition number"
                placeholder="Requisition #"
                value={requisitionInput}
                onChange={(e) => setRequisitionInput(e.target.value)}
                className="tm-input"
                style={{ width: 140, fontSize: 12.5, padding: "8px 10px" }}
              />
            </form>
          )}

          <input
            type="date"
            aria-label="From date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            style={dateInputStyle}
          />
          <span style={{ fontSize: 12, color: T.midGray }}>to</span>
          <input
            type="date"
            aria-label="To date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            style={dateInputStyle}
          />

          {(sessionId || requisitionNumber) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginLeft: 4 }}>
              {sessionId && (
                <Badge tone="info">
                  Session {sessionId.slice(0, 8)}
                  <button type="button" aria-label="Clear session filter" onClick={() => setSessionId("")} style={clearButton}><X size={11} /></button>
                </Badge>
              )}
              {requisitionNumber && (
                <Badge tone="info">
                  {requisitionNumber}
                  <button type="button" aria-label="Clear requisition filter" onClick={() => { setRequisitionNumber(""); setRequisitionInput(""); }} style={clearButton}><X size={11} /></button>
                </Badge>
              )}
            </div>
          )}
          {anyFilter && (
            <button type="button" className="tm-btn tm-btn-ghost" onClick={clearFilters} style={{ fontSize: 12 }}>
              Clear filters
            </button>
          )}

          {view === "activity" && (
            <button
              type="button"
              className="tm-btn tm-btn-ghost"
              data-audit="audit_export"
              onClick={handleExport}
              disabled={exporting}
              style={{ marginLeft: "auto", fontSize: 12 }}
            >
              {exporting ? "Exporting…" : "Export CSV"}
            </button>
          )}
          {filterError && (
            <div role="status" style={{ flexBasis: "100%", fontSize: 12, color: T.dangerFg }}>
              Could not load the filter options: {filterError}. The log itself still loads.
            </div>
          )}
        </TableToolbar>

        {view === "activity" ? (
          <>
            <TableColumnHeader
              isPhone={isPhone}
              columns={columns}
              labels={showFacility ? ["Time", "Actor", "Action", "Result", "Target", "Facility"] : ["Time", "Actor", "Action", "Result", "Target"]}
            />

            {!loaded && entries.length === 0 && <TableSkeletonRows />}
            {loaded && error && <TableErrorState message={error} onRetry={loadActivity} />}
            {loaded && !error && entries.length === 0 && (
              <TableEmptyState title="Nothing recorded yet" body="Every read and change in the app lands here as it happens." />
            )}

            {(loaded || entries.length > 0) &&
              !error &&
              <div className={`tm-stagger ${loaded ? "tm-refreshed" : "tm-refreshing"}`}>{entries.map((e, i) => {
                // Rows sharing a batch_id came from one bulk operation (e.g.
                // bulk delete) — collapsed into the FIRST (most recent) member
                // unless that batch has been expanded. The day separator below
                // still compares against entries[i-1] regardless of whether
                // that row rendered: a folded row occupies no screen space,
                // but it's still the same day either way, so the comparison
                // stays correct without any extra bookkeeping.
                const batchMembers = e.batchId ? entries.filter((x) => x.batchId === e.batchId) : null;
                const isBatchRepresentative = !batchMembers || batchMembers[0].id === e.id;
                const batchExpanded = e.batchId ? expandedBatches.has(e.batchId) : false;
                const foldedIntoBatch = !!batchMembers && batchMembers.length > 1 && !isBatchRepresentative && !batchExpanded;
                if (foldedIntoBatch) return null;

                const facility = facilityName(e.facilityId);
                const isRoutine = ROUTINE_READS.has(e.action);
                // A separator whenever the calendar day changes from the row
                // above — entries are newest-first, so this fires once per
                // day, not once per row. Never before the very first row:
                // the column header already sits right above it.
                const showDaySeparator = i === 0 || dayLabel(e.at) !== dayLabel(entries[i - 1].at);
                return (
                  <div key={e.id}>
                    {showDaySeparator && (
                      <div style={{ padding: "8px 16px 6px", fontSize: 10.5, fontWeight: 800, color: T.midGray, textTransform: "uppercase", letterSpacing: 0.5, background: "#FAFBFC", borderTop: i ? "1px solid #F1F5F9" : undefined }}>
                        {dayLabel(e.at)}
                      </div>
                    )}
                    <div
                      className="tm-row tm-rise"
                      role="button"
                      tabIndex={0}
                      onClick={() => openEntry(e.id)}
                      onKeyDown={activate(() => openEntry(e.id))}
                      style={{ ...tableRowLayout(isPhone, columns), borderTop: showDaySeparator ? undefined : "1px solid #F1F5F9", cursor: "pointer" }}
                    >
                      <div title={`${fmtRelative(e.at)} — ${fmtAbsolute(e.at)}`} style={{ fontSize: 12, color: T.midGray, fontFamily: "var(--font-mono), monospace", whiteSpace: "nowrap" }}>
                        {fmtShort(e.at)}
                      </div>
                      <div style={{ fontSize: 13, color: isRoutine ? T.midGray : T.navy, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {e.userEmail ?? "—"}
                      </div>
                      <div style={{ fontSize: 12.5, color: isRoutine ? T.midGray : T.navy, display: "flex", alignItems: "center", gap: 6 }}>
                        {e.action === "cross_facility_view" && (
                          <span title="A super_admin reading another facility's data">
                            <Badge tone="warning">
                              <Shield size={10} /> Cross-facility
                            </Badge>
                          </span>
                        )}
                        {e.action === "permission_denied" && (
                          <span title={e.details?.reason ? DENIAL_REASON_LABEL[e.details.reason] : undefined}>
                            <Badge tone="danger">
                              <Shield size={10} /> Denied
                            </Badge>
                          </span>
                        )}
                        {e.action !== "cross_facility_view" && e.action !== "permission_denied" && (
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={describeEntry(e)}>
                            {describeEntry(e)}
                          </span>
                        )}
                        {!!batchMembers && batchMembers.length > 1 && isBatchRepresentative && (
                          <button
                            type="button"
                            onClick={(ev) => { ev.stopPropagation(); toggleBatch(e.batchId!); }}
                            onKeyDown={(ev) => ev.stopPropagation()}
                            style={{ background: "none", border: "none", padding: 0, color: T.blue, fontWeight: 700, fontSize: 11, cursor: "pointer", fontFamily: "inherit", textDecoration: "underline" }}
                          >
                            {batchExpanded ? "Collapse" : `+${batchMembers.length - 1} more`}
                          </button>
                        )}
                      </div>
                      <div>
                        {/* Quiet for a success, a badge for anything else — a failure is what the eye should find. */}
                        {e.outcome === "success" ? (
                          <span style={{ fontSize: 12, color: T.midGray }}>{e.httpStatus ? `OK · ${e.httpStatus}` : "OK"}</span>
                        ) : (
                          <span title={e.error ?? undefined}>
                            <Badge tone={OUTCOME_TONE[e.outcome]}>{OUTCOME_LABEL[e.outcome]}{e.httpStatus ? ` · ${e.httpStatus}` : ""}</Badge>
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {!!batchMembers && batchMembers.length > 1 && isBatchRepresentative && !batchExpanded ? (
                          <span style={{ color: T.midGray }}>{batchMembers.length} requisitions</span>
                        ) : e.requisitionNumber ? (
                          <button
                            type="button"
                            onClick={(ev) => { ev.stopPropagation(); openRequisition(e.requisitionNumber!); }}
                            onKeyDown={(ev) => ev.stopPropagation()}
                            title={`Show everything on ${e.requisitionNumber}`}
                            style={{ background: "none", border: "none", padding: 0, color: T.blue, fontWeight: 700, fontSize: 12.5, cursor: "pointer", fontFamily: "inherit" }}
                          >
                            {e.requisitionNumber}
                          </button>
                        ) : (
                          <span style={{ color: T.midGray }}>{e.targetEmail ?? "—"}</span>
                        )}
                      </div>
                      {showFacility && (
                        <div style={{ fontSize: 12.5, color: T.midGray, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {facility}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}</div>}
          </>
        ) : (
          <>
            <TableColumnHeader isPhone={isPhone} columns={SESSION_COLUMNS} labels={["Actor", "Started", "Ended", "Duration", "Events"]} />

            {!sessLoaded && sessions.length === 0 && <TableSkeletonRows />}
            {sessLoaded && sessError && <TableErrorState message={sessError} onRetry={loadSessions} />}
            {sessLoaded && !sessError && sessions.length === 0 && (
              <TableEmptyState title="No sessions recorded yet" body="Every sign-in from here on starts one." />
            )}

            {(sessLoaded || sessions.length > 0) &&
              !sessError &&
              <div className={`tm-stagger ${sessLoaded ? "tm-refreshed" : "tm-refreshing"}`}>{sessions.map((s, i) => (
                <div
                  key={s.sessionId}
                  className="tm-row tm-rise"
                  role="button"
                  tabIndex={0}
                  onClick={() => openSession(s.sessionId)}
                  onKeyDown={activate(() => openSession(s.sessionId))}
                  style={{ ...tableRowLayout(isPhone, SESSION_COLUMNS), borderTop: i ? "1px solid #F1F5F9" : undefined, cursor: "pointer" }}
                >
                  <div style={{ fontSize: 13, color: T.navy, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {s.userEmail ?? "—"}
                  </div>
                  <div title={`${fmtRelative(s.startedAt)} — ${fmtAbsolute(s.startedAt)}`} style={{ fontSize: 12, color: T.midGray, fontFamily: "var(--font-mono), monospace", whiteSpace: "nowrap" }}>
                    {fmtShort(s.startedAt)}
                  </div>
                  <div>
                    {s.signedOut ? (
                      <Badge tone="neutral">Signed out {fmtRelative(s.lastActivityAt)}</Badge>
                    ) : (
                      <Badge tone="success">Active — last seen {fmtRelative(s.lastActivityAt)}</Badge>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}>
                    {fmtDuration(s.startedAt, s.lastActivityAt)}
                  </div>
                  <div>
                    <Badge tone={activityTone(s.eventCount)}>{s.eventCount}</Badge>
                  </div>
                </div>
              ))}</div>}
          </>
        )}
      </TablePanel>

      {view === "activity" && loaded && !error && nextCursor && (
        <div style={{ display: "flex", justifyContent: "center", marginTop: 14 }}>
          <button type="button" className="tm-btn tm-btn-ghost" onClick={loadMoreActivity} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      )}
      {view === "sessions" && sessLoaded && !sessError && sessNextCursor && (
        <div style={{ display: "flex", justifyContent: "center", marginTop: 14 }}>
          <button type="button" className="tm-btn tm-btn-ghost" onClick={loadMoreSessions} disabled={sessLoadingMore}>
            {sessLoadingMore ? "Loading…" : "Load more"}
          </button>
        </div>
      )}

    </div>
  );
}
