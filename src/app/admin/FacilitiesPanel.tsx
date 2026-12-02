"use client";

import { Icd10Card } from "./LabsPanel";
import { useEffect, useId, useRef, useState } from "react";
import { Plus, ChevronRight } from "lucide-react";
import {
  fetchAdminFacilities,
  createAdminFacility,
  type AdminFacility,
} from "@/lib/apiClient";

import { T } from "../theme";
import { useBreakpoint } from "../useBreakpoint";
import { useDialog } from "../useDialog";
import { activate } from "../queue/shared";
import { withViewTransition } from "../viewTransition";
import type { ConfirmRequest } from "../queue/modals";
import { FacilityDetail, configGaps } from "./FacilityDetail";
import {
  Badge,
  TablePanel,
  TableToolbar,
  TableColumnHeader,
  TableSkeletonRows,
  TableErrorState,
  TableEmptyState,
  tableRowLayout,
  type BadgeTone,
} from "./shared";

/** [Name] [Code] [Status] [Lab config] [Today] [Exception rate] [›] — named and commented, matching QUEUE_COLUMNS's own convention. Was duplicated verbatim at two lines before this refactor. */
const FACILITIES_COLUMNS = "1.6fr 100px 110px 160px 80px 130px 32px";

/**
 * Judgment-call thresholds, not a documented SLA — see the plan this came
 * from. <2% reads as healthy, <10% worth a look, anything higher worth
 * investigating.
 */
function exceptionRateTone(rate: number | null): BadgeTone {
  if (rate === null) return "neutral";
  if (rate < 2) return "success";
  if (rate < 10) return "warning";
  return "danger";
}

export function FacilitiesPanel({
  onToast,
  onConfirm,
}: {
  onToast: (text: string, kind?: "ok" | "bad") => void;
  onConfirm: (req: ConfirmRequest) => void;
}) {
  const [facilities, setFacilities] = useState<AdminFacility[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const isPhone = useBreakpoint() === "phone";

  // The error clears when an answer lands, not when the request goes out —
  // nothing is set synchronously from the effect that calls this.
  const load = () => {
    fetchAdminFacilities()
      .then((r) => {
        setFacilities(r.facilities);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  useEffect(load, []);

  if (selectedId) {
    return (
      <FacilityDetail
        id={selectedId}
        onBack={() => {
          withViewTransition(() => setSelectedId(null));
          load();
        }}
        onToast={onToast}
        onConfirm={onConfirm}
      />
    );
  }

  return (
    <div>
      <Icd10Card onToast={onToast} />
      <TablePanel>
        <TableToolbar>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: T.navy }}>
            {facilities ? `${facilities.length} facilit${facilities.length === 1 ? "y" : "ies"}` : "Facilities"}
          </div>
          <div style={{ marginLeft: "auto" }}>
            <button className="tm-btn tm-btn-primary" onClick={() => setCreateOpen(true)}>
              <Plus size={14} /> Create facility
            </button>
          </div>
        </TableToolbar>

        {facilities && facilities.length > 0 && (
          <TableColumnHeader
            isPhone={isPhone}
            columns={FACILITIES_COLUMNS}
            labels={["Name", "Code", "Status", "Lab config", "Today", "Exception rate", ""]}
          />
        )}

        {!facilities && !error && <TableSkeletonRows count={2} />}
        {error && <TableErrorState message={error} onRetry={load} />}
        {facilities && facilities.length === 0 && (
          <TableEmptyState title="No facilities yet" body="Create one, then invite its first administrator." />
        )}

        {<div className="tm-stagger">{facilities?.map((f, i) => {
          const gaps = configGaps(f.labConfig);
          return (
            <div
              key={f.id}
              className="tm-row tm-rise"
              role="button"
              tabIndex={0}
              onClick={() => withViewTransition(() => setSelectedId(f.id))}
              onKeyDown={activate(() => withViewTransition(() => setSelectedId(f.id)))}
              style={{ ...tableRowLayout(isPhone, FACILITIES_COLUMNS), borderTop: i ? "1px solid #F1F5F9" : undefined, cursor: "pointer" }}
            >
              <div style={{ fontSize: 13, fontWeight: 600, color: T.navy }}>{f.name}</div>
              <div style={{ fontSize: 12.5, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}>{f.code}</div>
              <div>
                <Badge tone={f.active ? "success" : "neutral"}>{f.active ? "Active" : "Deactivated"}</Badge>
              </div>
              <div>
                <Badge tone={gaps.length === 0 ? "success" : "warning"}>
                  {gaps.length === 0 ? "Configured" : `Incomplete (${gaps.length})`}
                </Badge>
              </div>
              <div style={{ fontSize: 12.5, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}>
                {f.stats?.todayIntake ?? "—"}
              </div>
              <div>
                <Badge tone={exceptionRateTone(f.stats?.exceptionRate ?? null)}>
                  {f.stats?.exceptionRate === null || f.stats?.exceptionRate === undefined ? "—" : `${f.stats.exceptionRate}%`}
                </Badge>
              </div>
              <div style={{ color: T.midGray, display: "flex", justifyContent: "center" }}>
                <ChevronRight size={16} />
              </div>
            </div>
          );
        })}</div>}
      </TablePanel>

      {createOpen && (
        <CreateFacilityModal
          onClose={() => setCreateOpen(false)}
          onCreated={(f) => {
            setCreateOpen(false);
            load();
            onToast(`${f.name} created`);
          }}
        />
      )}
    </div>
  );
}

function CreateFacilityModal({ onClose, onCreated }: { onClose: () => void; onCreated: (f: AdminFacility) => void }) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const { facility } = await createAdminFacility({ name: name.trim(), code: code.trim() });
      onCreated(facility);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: "100%", boxSizing: "border-box", border: "1.5px solid #CBD5E1", background: "#fff", color: T.navy,
    colorScheme: "light", borderRadius: 10, padding: "8px 10px", fontSize: 13.5, fontFamily: "inherit", marginBottom: 14,
  };
  const titleId = useId();
  const { ref: dialogRef, props: dialogProps } = useDialog<HTMLFormElement>({ onClose, labelledBy: titleId });

  return (
    <div data-tm-modal className="tm-modal-backdrop" onClick={onClose} style={{ zIndex: 70 }}>
      <form ref={dialogRef} {...dialogProps} className="tm-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit} style={{ maxWidth: 420 }}>
        <div id={titleId} style={{ fontWeight: 800, fontSize: 16, color: T.navy }}>Create a facility</div>

        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>NAME</label>
        <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus style={inputStyle} />

        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>
          CODE — permanent, becomes the prefix on every requisition number
        </label>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="e.g. HRC"
          required
          // Same shape the server enforces: a letter, then 1–7 letters or
          // digits. Said here so the browser refuses it before the round trip.
          pattern="[A-Za-z][A-Za-z0-9]{1,7}"
          minLength={2}
          maxLength={8}
          title="2–8 characters: a letter followed by letters or digits"
          style={{ ...inputStyle, marginBottom: 6, fontFamily: "var(--font-mono), monospace" }}
        />
        {/* A code is permanent, so show what it will look like before it is chosen. */}
        <div style={{ fontSize: 11.5, color: T.midGray, marginBottom: 14, lineHeight: 1.4 }}>
          Requisition numbers will look like <span style={{ fontFamily: "var(--font-mono), monospace", color: T.navy, fontWeight: 700 }}>{code || "CODE"}-00001</span>
        </div>

        {error && (
          <div style={{ background: T.dangerBg, border: "1px solid #FECACA", color: T.dangerFg, borderRadius: 10, padding: "7px 10px", fontSize: 12, marginBottom: 14 }}>
            {error}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" className="tm-btn tm-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="tm-btn tm-btn-primary" disabled={busy}>{busy ? "Creating…" : "Create"}</button>
        </div>
      </form>
    </div>
  );
}
