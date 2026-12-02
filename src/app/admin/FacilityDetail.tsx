"use client";

import { useEffect, useState } from "react";
import { PagePicker, describeScanPages } from "../PagePicker";
import { ALL_SCAN_PAGES } from "@/lib/scanPages";
import { ArrowLeft, AlertTriangle, Check } from "lucide-react";
import { fetchAdminFacility, updateAdminFacility, type AdminFacility } from "@/lib/apiClient";
import type { FacilityConfig } from "@/lib/types";
import { T } from "../theme";
import type { ConfirmRequest } from "../queue/modals";
import { Badge, Select } from "./shared";
import { LabsSection } from "./LabsPanel";

/** Labelled so "prod" reads as what it is: the one that sends real orders. */
const ENVIRONMENTS: { value: string; label: string }[] = [
  { value: "dev", label: "dev — developer sandbox" },
  { value: "qa", label: "qa — lab test environment" },
  { value: "uat", label: "uat — acceptance testing" },
  { value: "prod", label: "prod — live orders" },
];

/**
 * Every field a submission needs, mirroring buildCreateOrderPayload's own gaps.
 *
 * Lives here rather than in the list that also uses it, because this is the
 * screen where a gap is explained and fixed; the list's "Incomplete (n)" badge
 * is a summary of this answer, not a second opinion on it.
 */
export function configGaps(c: FacilityConfig): string[] {
  const gaps: string[] = [];
  if (c.sendCreateOrder !== false) {
    if (c.labId === null) gaps.push("Lab ID");
    if (!c.environment) gaps.push("Environment");
    if (!c.facilityId) gaps.push("Facility ID");
  }
  // Mirrors ceOrderPayload.ts: CE refuses an order without the EMR ID.
  if (c.sendCe !== false) {
    if (!c.ceEmrId) gaps.push("CE EMR ID");
    // CE refuses an order without the facility's address or a Venipuncture value (QA, 2026-10-06).
    if (!c.addressStreet || !c.addressCity || !c.addressState || !c.addressZip) gaps.push("facility address");
    if (!c.ceVenipuncture) gaps.push("Venipuncture default");
  }
  if (c.sendCe === false && c.sendCreateOrder === false) gaps.push("an order API to send to");
  return gaps;
}

const ORDER_APIS = [
  { value: "createorder", label: "Project One createorder (new)" },
  { value: "ce", label: "CE order API (legacy)" },
  { value: "none", label: "Not sending (paused)" },
] as const;

const CE_SPECIMEN_TYPES: { value: string; label: string }[] = [
  { value: "facility", label: "Collected by the facility" },
  { value: "pickup", label: "Collected by the facility, pickup needed" },
  { value: "lab", label: "Lab collects" },
];

const sectionLabel: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  color: T.midGray,
  textTransform: "uppercase",
  letterSpacing: 0.4,
};

const fieldLabel: React.CSSProperties = { display: "block", fontSize: 11, fontWeight: 700, color: T.midGray, marginBottom: 4 };

const card: React.CSSProperties = {
  background: "#fff",
  border: "1px solid #E2E8F0",
  borderRadius: 14,
  padding: 20,
  marginBottom: 16,
  boxShadow: T.shadowCard,
};

/** One labelled control. `hint` is for the fields whose names are lab jargon rather than English. */
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label style={fieldLabel}>{label}</label>
      {children}
      {hint && <div style={{ fontSize: 10.5, color: T.midGray, marginTop: 4, lineHeight: 1.4 }}>{hint}</div>}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={card}>
      <div style={{ ...sectionLabel, marginBottom: 12 }}>{title}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 14 }}>
        {children}
      </div>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div>
      <div className="tm-skeleton" style={{ height: 32, width: 140, borderRadius: 12, marginBottom: 12 }} />
      {[0, 1, 2].map((i) => (
        <div key={i} style={{ ...card, height: i === 0 ? 96 : 150 }} />
      ))}
    </div>
  );
}

export function FacilityDetail({
  id,
  onBack,
  onToast,
  onConfirm,
}: {
  id: string;
  onBack: () => void;
  onToast: (text: string, kind?: "ok" | "bad") => void;
  onConfirm: (req: ConfirmRequest) => void;
}) {

  const [facility, setFacility] = useState<AdminFacility | null>(null);
  const [name, setName] = useState("");
  const [cfg, setCfg] = useState<FacilityConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Save failures show HERE as well as in a toast — a toast that has faded is no help to someone still looking at the form that refused. */
  const [saveError, setSaveError] = useState<string | null>(null);

  const load = () => {
    fetchAdminFacility(id)
      .then((r) => {
        setFacility(r.facility);
        setName(r.facility.name);
        setCfg(r.facility.labConfig);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  };

  useEffect(load, [id]);

  if (error) {
    return (
      <div>
        <button className="tm-btn tm-btn-ghost" onClick={onBack} style={{ marginBottom: 12 }}>
          <ArrowLeft size={14} /> All facilities
        </button>
        <div style={{ background: T.dangerBg, border: "1px solid #FECACA", color: T.dangerFg, borderRadius: 10, padding: "10px 12px", fontSize: 12.5 }}>
          {error}
        </div>
      </div>
    );
  }
  if (!facility || !cfg) return <DetailSkeleton />;
  const orderApi = cfg.sendCe === true ? "ce" : cfg.sendCreateOrder !== false ? "createorder" : "none";

  const dirtyName = name !== facility.name;
  const dirtyConfig = JSON.stringify(cfg) !== JSON.stringify(facility.labConfig);
  const dirty = dirtyName || dirtyConfig;
  const gaps = configGaps(cfg);

  // Leaving with unsaved edits used to discard them without a word. Everything
  // on this screen is typed by hand and some of it decides where a patient's
  // order is sent, so it is worth one question.
  const back = () => {
    if (!dirty) return onBack();
    onConfirm({
      title: "Discard unsaved changes?",
      body: "This facility has edits that have not been saved. Leaving now loses them.",
      confirmLabel: "Discard changes",
      onConfirm: onBack,
    });
  };

  // Checked here as well as on the server: a pattern that does not compile
  // would otherwise come back as a bare 500.
  const patternError = (() => {
    const raw = cfg.accessionPattern?.trim();
    if (!raw) return null;
    try {
      new RegExp(raw);
      return null;
    } catch {
      return "Not a valid regular expression";
    }
  })();

  const save = async () => {
    if (patternError) {
      setSaveError(`Accession pattern: ${patternError.toLowerCase()}`);
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const patch: { name?: string; labConfig?: Partial<FacilityConfig> } = {};
      if (dirtyName) patch.name = name;
      if (dirtyConfig) patch.labConfig = cfg;
      const { facility: updated } = await updateAdminFacility(id, patch);
      setFacility(updated);
      setName(updated.name);
      setCfg(updated.labConfig);
      onToast("Saved");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveError(message);
      onToast(message, "bad");
    } finally {
      setBusy(false);
    }
  };

  const setActive = async (active: boolean) => {
    // The reactivate path had no error handling at all, so a failed request
    // was an unhandled rejection and the button simply did nothing.
    try {
      const { facility: updated } = await updateAdminFacility(id, { active });
      setFacility(updated);
      onToast(active ? "Facility reactivated" : "Facility deactivated");
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "bad");
    }
  };

  const askDeactivate = () =>
    onConfirm({
      title: `Deactivate ${facility.name}?`,
      body: "Everyone at this facility is signed out and no new documents will be accepted. Existing requisitions are untouched — they are a clinical record.",
      confirmLabel: "Deactivate",
      onConfirm: () => void setActive(false),
    });

  // Every field carries a hint and a placeholder: these names are the lab's
  // jargon, and the person filling them in is copying from an onboarding
  // email, not from memory.
  const numField = (key: keyof FacilityConfig, label: string, hint: string, placeholder = "e.g. 42") => (
    <Field label={label} hint={hint}>
      <input
        type="number"
        className="tm-input"
        value={(cfg[key] as number | null) ?? ""}
        placeholder={placeholder}
        onChange={(e) => setCfg({ ...cfg, [key]: e.target.value === "" ? null : Number(e.target.value) })}
        style={{ width: "100%" }}
      />
    </Field>
  );

  const textField = (key: keyof FacilityConfig, label: string, hint: string, placeholder: string) => (
    <Field label={label} hint={hint}>
      <input
        className="tm-input"
        value={(cfg[key] as string | null) ?? ""}
        placeholder={placeholder}
        onChange={(e) => setCfg({ ...cfg, [key]: e.target.value === "" ? null : e.target.value })}
        style={{ width: "100%" }}
      />
    </Field>
  );

  return (
    <div style={{ maxWidth: 880 }}>
      <button className="tm-btn tm-btn-ghost" onClick={back} style={{ marginBottom: 12 }}>
        <ArrowLeft size={14} /> All facilities
      </button>

      {/* Identity */}
      <div style={card}>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <label htmlFor="facility-name" style={fieldLabel}>
              Facility name
            </label>
            <input
              id="facility-name"
              className="tm-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              style={{ width: "100%", fontSize: 16, fontWeight: 700, color: T.navy }}
            />
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, paddingBottom: 2 }}>
            <span
              title="The prefix on every requisition number from this facility. Permanent."
              style={{ fontSize: 12, color: T.midGray, fontFamily: "var(--font-mono), monospace" }}
            >
              {facility.code}
            </span>
            <Badge tone={facility.active ? "success" : "neutral"}>{facility.active ? "Active" : "Deactivated"}</Badge>
          </div>
        </div>
      </div>

      {/* What is missing before this facility can send anything. This used to
          exist only as a count on the list screen — the screen you fix it on
          never said which fields it meant. */}
      <div
        style={{
          ...card,
          display: "flex",
          gap: 10,
          alignItems: "flex-start",
          background: gaps.length ? T.warningBg : T.successBg,
          border: `1px solid ${gaps.length ? "#FDE68A" : "#A7F3D0"}`,
        }}
      >
        {gaps.length ? <AlertTriangle size={16} color={T.warningFg} /> : <Check size={16} color={T.successFg} />}
        <div style={{ fontSize: 12.5, color: gaps.length ? T.warningFg : T.successFg, lineHeight: 1.5 }}>
          {gaps.length ? (
            <>
              <strong>Not ready to send orders.</strong> Missing: {gaps.join(", ")}. Orders from this facility are held
              until these are set.
            </>
          ) : (
            <>
              <strong>Ready to send orders.</strong> Every field the laboratory requires is set.
            </>
          )}
        </div>
      </div>

      <Section title="Where orders go">
        <Field label="Order API" hint="Project One takes a facility's orders through one API only, never both.">
          {ORDER_APIS.map((o) => (
            <label key={o.value} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: T.navy, cursor: "pointer" }}>
              <input type="radio" name="orderApi" checked={orderApi === o.value} onChange={() => setCfg({ ...cfg, sendCreateOrder: o.value === "createorder", sendCe: o.value === "ce" })} />
              {o.label}
            </label>
          ))}
        </Field>
      </Section>

      {orderApi === "ce" && (
      <Section title="CE order API">
        {textField("ceEmrId", "EMR ID", "This facility's EMR ID in CE (RequisitionFacility.EMRID). Not the createorder Facility ID. Required for CE.", "e.g. 4021")}
        {textField("addressStreet", "Facility street", "The facility's own address, sent with every CE order.", "e.g. 2 Care Blvd")}
        {textField("addressCity", "City", "", "e.g. New Orleans")}
        {textField("addressState", "State", "Two letters.", "e.g. LA")}
        {textField("addressZip", "ZIP", "", "e.g. 70112")}
        <Field label="Specimen collection" hint="Default for every order. Where the requisition says otherwise, that wins.">
          <Select value={cfg.ceSpecimenType ?? "facility"} onChange={(e) => setCfg({ ...cfg, ceSpecimenType: e.target.value as FacilityConfig["ceSpecimenType"] })}>
            {CE_SPECIMEN_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Venipuncture" hint="Default for every order. Where the requisition says otherwise, that wins.">
          <Select value={cfg.ceVenipuncture ?? ""} onChange={(e) => setCfg({ ...cfg, ceVenipuncture: (e.target.value || null) as FacilityConfig["ceVenipuncture"] })}>
            <option value="">Not set</option>
            <option value="Yes">Yes</option>
            <option value="No">No</option>
          </Select>
        </Field>
        {textField("ceSourceTube", "Source tube", "Default tube, e.g. SST or 1 LAV 1 SST. A specimen type read off the requisition wins.", "e.g. SST")}
      </Section>
      )}

      {orderApi === "createorder" && (
      <>
      <Section title="createorder — lab routing">
        {numField("labId", "Lab ID", "Which laboratory receives these orders. Numeric, from the lab's onboarding details.")}
        {numField("primaryLabId", "Primary Lab ID", "Defaults to Lab ID when blank.", "same as Lab ID")}
        {numField("masterIntegrationId", "Master Integration ID", "The lab's id for this integration. Leave blank if the lab did not provide one.", "optional")}
        <Field label="Environment" hint="Which of the lab's environments to send to. Only prod delivers orders to a real laboratory queue.">
          <Select value={cfg.environment ?? ""} onChange={(e) => setCfg({ ...cfg, environment: e.target.value || null })}>
            <option value="">Not set</option>
            {ENVIRONMENTS.map((e) => (
              <option key={e.value} value={e.value}>
                {e.label}
              </option>
            ))}
          </Select>
        </Field>
        {textField("requisitionStatusCode", "Requisition Status Code", "The status the lab expects on a new order. The default is what most labs use.", "e.g. 2")}
      </Section>

      <Section title="createorder — how the lab identifies this facility">
        {textField("facilityId", "Facility ID", "This facility's identifier in the lab's own system. Required.", "e.g. 10234")}
        {textField("facilityExternalCode", "Facility External Code", "A second code some labs assign; blank if yours does not.", "optional")}
        {textField("facilityIdType", "Facility ID Type", "What kind of identifier Facility ID is, in the lab's terms.", "e.g. NPI")}
      </Section>
      </>
      )}

      <Section title="Performing labs & compendium">
        <LabsSection facilityId={id} api={orderApi} onToast={onToast} />
      </Section>

      <Section title="Capture">
        <Field
          label="Accession pattern"
          hint={
            patternError ??
            "Regular expression for the lab accession printed on the specimen sticker, e.g. ^[A-Z]{1,2}\\d{8,}$. Decides where one requisition ends and the next begins in a batch PDF. Blank uses the built-in shape."
          }
        >
          <input
            className="tm-input"
            value={cfg.accessionPattern ?? ""}
            onChange={(e) => setCfg({ ...cfg, accessionPattern: e.target.value === "" ? null : e.target.value })}
            style={{ width: "100%", fontFamily: "var(--font-mono), monospace", ...(patternError ? { borderColor: "#FECACA" } : {}) }}
            spellCheck={false}
          />
        </Field>
        <Field
          label="Pages to read from each order"
          hint={`Reading: ${describeScanPages(cfg.scanPages ?? null).toLowerCase()}. Click a page to turn it on or off — fewer pages means faster, cheaper orders. Reviewers still see every page, and each user can change this for themselves in Settings.`}
        >
          <PagePicker
            value={cfg.scanPages ?? ALL_SCAN_PAGES}
            onToggle={(n) => {
              const current = cfg.scanPages ?? ALL_SCAN_PAGES;
              const next = current.includes(n) ? current.filter((p) => p !== n) : [...current, n].sort((a, b) => a - b);
              // Nothing ticked reads as "every page", the default.
              setCfg({ ...cfg, scanPages: next.length === 0 ? null : next });
            }}
          />
        </Field>
        <Field label="Deep scan" hint="Roughly ten times the cost and time of a normal scan. Off, the switch on the upload screen is refused.">
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: T.navy, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={cfg.allowDeepExtract !== false}
              onChange={(e) => setCfg({ ...cfg, allowDeepExtract: e.target.checked })}
            />
            Allow uploads to use Deep scan
          </label>
        </Field>
        <Field
          label="Extraction notes"
          hint="Plain-English tips added to the AI prompt for this facility's forms, e.g. “Patient address, sex and insurance are on page 2.” Keep it to a few lines; applies to new uploads and retries."
        >
          <textarea
            className="tm-input"
            rows={4}
            maxLength={2000}
            value={cfg.extractionNotes ?? ""}
            onChange={(e) => setCfg({ ...cfg, extractionNotes: e.target.value === "" ? null : e.target.value })}
            style={{ width: "100%", resize: "vertical" }}
          />
        </Field>
        <Field
          label="Split notes"
          hint="Plain-English tips for cutting a batch PDF into one order per patient, e.g. “Each order starts with the lab requisition form; the facesheet and insurance card behind it belong to the same patient.” Used on multi-page uploads only."
        >
          <textarea
            className="tm-input"
            rows={4}
            maxLength={2000}
            value={cfg.splitNotes ?? ""}
            onChange={(e) => setCfg({ ...cfg, splitNotes: e.target.value === "" ? null : e.target.value })}
            style={{ width: "100%", resize: "vertical" }}
          />
        </Field>
      </Section>

      {saveError && (
        <div
          style={{
            background: T.dangerBg,
            border: "1px solid #FECACA",
            color: T.dangerFg,
            borderRadius: 10,
            padding: "10px 12px",
            fontSize: 12.5,
            marginBottom: 12,
          }}
        >
          {saveError}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
        <div style={{ fontSize: 11.5, color: T.midGray, flex: 1, minWidth: 200, lineHeight: 1.5 }}>
          Credentials for reaching the lab (base URL, username, password) are set per deployment, not here.
        </div>
        <button className="tm-btn tm-btn-primary" disabled={busy || !dirty} onClick={save}>
          {busy ? "Saving…" : "Save changes"}
        </button>
      </div>

      {/* Deactivation used to sit in the title row, one stray click from the
          facility name. It is the only irreversible-feeling control here. */}
      <div style={{ ...card, borderColor: "#FECACA", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ ...sectionLabel, color: T.dangerFg, marginBottom: 4 }}>
            {facility.active ? "Deactivate facility" : "Facility is deactivated"}
          </div>
          <div style={{ fontSize: 12, color: T.midGray, lineHeight: 1.5 }}>
            {facility.active
              ? "Signs everyone here out and stops new documents. Existing requisitions are kept."
              : "Nobody here can sign in and no new documents are accepted. Existing requisitions are untouched."}
          </div>
        </div>
        {facility.active ? (
          <button className="tm-btn tm-btn-danger" onClick={askDeactivate}>
            Deactivate
          </button>
        ) : (
          <button className="tm-btn tm-btn-ghost" onClick={() => void setActive(true)}>
            Reactivate
          </button>
        )}
      </div>
    </div>
  );
}
