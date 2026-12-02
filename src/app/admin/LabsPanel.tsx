"use client";

// Which performing labs a facility orders from, and the compendium upload.
// Used inside FacilityDetail (super_admin, any facility) and as the "Lab
// compendium" tab (facility_admin, their own facility).

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Trash2, Upload } from "lucide-react";
import { deleteLab, fetchFacilityLabs, fetchIcd10Count, fetchLabs, saveFacilityLabs, uploadCompendium, uploadIcd10, type PerformingLab } from "@/lib/apiClient";
import { T, Spinner } from "../theme";

const API_LABELS = { createorder: "createorder", ce: "CE" } as const;

/** `api` is the facility's order API: only that API's compendium is shown and uploaded here (0057). */
export function LabsSection({ facilityId, api, onToast }: { facilityId: string; api: "createorder" | "ce" | "none"; onToast: (text: string, kind?: "ok" | "bad") => void }) {
  const [labs, setLabs] = useState<PerformingLab[] | null>(null);
  const [assigned, setAssigned] = useState<string[]>([]);
  const [saved, setSaved] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Re-fetched after an upload (version bumps); the labs list is shared, so
  // another facility's upload shows here on the next open.
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([fetchLabs(), fetchFacilityLabs(facilityId)])
      .then(([all, ids]) => { if (!live) return; setLabs(all); setAssigned(ids); setSaved(ids); })
      .catch((err: unknown) => { if (live) onToast(err instanceof Error ? err.message : "Could not load the labs", "bad"); });
    return () => { live = false; };
  }, [facilityId, version, onToast]);

  const dirty = assigned.join("|") !== saved.join("|");
  // Ticks on the other API's labs are kept but not shown; ordering is among the shown ones.
  const shownIds = new Set((labs ?? []).filter((l) => l.api === api).map((l) => l.id));
  const move = (id: string, by: -1 | 1) => setAssigned((ids) => {
    const vis = ids.filter((x) => shownIds.has(x));
    const i = vis.indexOf(id); const j = i + by;
    if (i < 0 || j < 0 || j >= vis.length) return ids;
    [vis[i], vis[j]] = [vis[j], vis[i]];
    return [...vis, ...ids.filter((x) => !shownIds.has(x))];
  });
  const save = async () => {
    setBusy(true);
    try { await saveFacilityLabs(facilityId, assigned); setSaved(assigned); onToast("Performing labs saved."); }
    catch (err) { onToast(err instanceof Error ? err.message : "Could not save", "bad"); }
    finally { setBusy(false); }
  };
  const upload = async (file: File) => {
    setBusy(true);
    try {
      if (api === "none") return;
      const result = await uploadCompendium(file, api);
      onToast(`Compendium loaded: ${result.labs.map((l) => `${l.name} (${l.entries})`).join(", ")}${result.skipped ? ` · ${result.skipped} incomplete rows skipped` : ""}`);
      setVersion((v) => v + 1);
    } catch (err) { onToast(err instanceof Error ? err.message : "Could not import the file", "bad"); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  };

  const remove = async (lab: PerformingLab) => {
    if (!window.confirm(`Delete ${lab.name} and its ${lab.entryCount.toLocaleString()} rows? Every facility that uses it loses it too.`)) return;
    setBusy(true);
    try {
      await deleteLab(lab.id);
      setAssigned((ids) => ids.filter((x) => x !== lab.id));
      setSaved((ids) => ids.filter((x) => x !== lab.id));
      onToast(`${lab.name} deleted.`);
      setVersion((v) => v + 1);
    } catch (err) { onToast(err instanceof Error ? err.message : "Could not delete the lab", "bad"); }
    finally { setBusy(false); }
  };

  if (api === "none") return <div style={{ color: T.midGray, fontSize: 13 }}>This facility is paused. Pick an order API above to choose its labs.</div>;
  if (!labs) return <div style={{ color: T.midGray, fontSize: 13 }}>Loading labs…</div>;
  const apiLabs = labs.filter((l) => l.api === api);
  const byId = new Map(apiLabs.map((l) => [l.id, l]));
  const shownAssigned = assigned.filter((id) => byId.has(id));
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div style={{ fontSize: 12.5, color: T.midGray, lineHeight: 1.45 }}>
        Showing the {API_LABELS[api]} compendium. Ordered tests are matched against the labs ticked here; when a name exists at more than one, the higher lab wins. With no lab ticked, test names are sent to the lab as they were read.
      </div>
      {apiLabs.length === 0 ? (
        <div style={{ fontSize: 13 }}>No {API_LABELS[api]} compendium has been loaded yet — upload the lab&apos;s spreadsheet below.</div>
      ) : (
        <div style={{ display: "grid", gap: 6 }}>
          {[...shownAssigned.map((id) => byId.get(id)).filter((l): l is PerformingLab => Boolean(l)), ...apiLabs.filter((l) => !assigned.includes(l.id))].map((lab) => {
            const on = assigned.includes(lab.id);
            const idx = shownAssigned.indexOf(lab.id);
            return (
              <label key={lab.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", border: "1px solid #E2E8F0", borderRadius: 10, background: on ? "#F8FAFC" : "#fff", fontSize: 13 }}>
                <input type="checkbox" checked={on} onChange={(e) => setAssigned((ids) => (e.target.checked ? [...ids, lab.id] : ids.filter((x) => x !== lab.id)))} />
                <span style={{ flex: 1, minWidth: 0, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lab.name}</span>
                <span style={{ color: T.midGray, whiteSpace: "nowrap" }}>{lab.entryCount.toLocaleString()} rows</span>
                {on && (
                  <span style={{ display: "inline-flex", gap: 2 }}>
                    <button type="button" className="tm-btn tm-btn-ghost" aria-label={`Move ${lab.name} up`} disabled={idx === 0} onClick={() => move(lab.id, -1)} style={{ padding: 4 }}><ArrowUp size={14} /></button>
                    <button type="button" className="tm-btn tm-btn-ghost" aria-label={`Move ${lab.name} down`} disabled={idx === shownAssigned.length - 1} onClick={() => move(lab.id, 1)} style={{ padding: 4 }}><ArrowDown size={14} /></button>
                  </span>
                )}
                <button type="button" className="tm-btn tm-btn-ghost" aria-label={`Delete ${lab.name}`} title="Delete this lab" disabled={busy} onClick={(e) => { e.preventDefault(); void remove(lab); }} style={{ padding: 4, color: "#B91C1C" }}><Trash2 size={14} /></button>
              </label>
            );
          })}
        </div>
      )}
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="tm-btn tm-btn-primary" disabled={!dirty || busy} onClick={save}>Save labs</button>
        <input ref={fileRef} type="file" accept=".xlsx" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
        <button type="button" className="tm-btn tm-btn-ghost" disabled={busy} onClick={() => fileRef.current?.click()} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          {busy ? <Spinner size={13} /> : <Upload size={14} />} {busy ? "Working…" : `Upload ${API_LABELS[api]} compendium (.xlsx)`}
        </button>
        <span style={{ fontSize: 11.5, color: T.midGray }}>Columns: PanelName, PanelCode, TestName, TestCode; optional Units, SpecimenType, PerformingLab. Without PerformingLab the file name is the lab name. Each lab in the file replaces its previous rows.</span>
      </div>
    </div>
  );
}

/** The global ICD-10-CM list: how many codes are loaded, and the yearly re-upload. super_admin only. */
export function Icd10Card({ onToast }: { onToast: (text: string, kind?: "ok" | "bad") => void }) {
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    let live = true;
    fetchIcd10Count().then((n) => { if (live) setCount(n); }).catch(() => { if (live) setCount(0); });
    return () => { live = false; };
  }, []);
  const upload = async (file: File) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await uploadIcd10(file);
      setCount(r.codes);
      setResult(`Loaded ${r.codes.toLocaleString()} codes from ${file.name} — the previous list was replaced.`);
      onToast(`ICD-10 list loaded: ${r.codes.toLocaleString()} codes.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not import the file", "bad");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "10px 14px", marginBottom: 14, border: "1px solid #E2E8F0", borderRadius: 12, background: "#fff", fontSize: 13 }}>
      <span style={{ fontWeight: 700, color: T.navy }}>ICD-10-CM codes</span>
      <span style={{ color: T.midGray }}>{count === null ? "…" : count === 0 ? "not loaded — diagnoses go out as read" : `${count.toLocaleString()} codes · diagnoses are looked up and described from this list`}</span>
      <input ref={fileRef} type="file" accept=".txt" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
      <button type="button" className="tm-btn tm-btn-ghost" disabled={busy} onClick={() => fileRef.current?.click()} style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 6 }}>
        {busy ? <Spinner size={13} /> : <Upload size={14} />} {busy ? "Loading the list…" : "Upload icd10cm_codes_YYYY.txt"}
      </button>
      {busy && <div role="status" style={{ flexBasis: "100%", color: T.midGray, fontSize: 12 }}>Reading the file and replacing the current list — about 75,000 codes, this takes a little while.</div>}
      {!busy && result && <div role="status" style={{ flexBasis: "100%", color: "#15803D", fontSize: 12, fontWeight: 600 }}>{result}</div>}
    </div>
  );
}
