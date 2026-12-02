// The UI actions the browser records into the audit log, shared by the
// tracker (lib/auditTrack.ts) and the endpoint that stores them
// (api/audit/events). The server accepts ONLY these names, and only the
// properties below in the shapes below.
//
// NO PATIENT DATA, EVER. access_log is readable by a wider audience than the
// records themselves (see AccessDetails in lib/accessLog.ts), so an event says
// WHICH record, field or control — an id, a schema/row name, a control name —
// and never what anything contained: no typed text, no search terms, no values.
// cleanProps() below enforces that on the server rather than trusting the page.

export const UI_EVENTS = {
  "ui.click": "Clicked",
  "record.open": "Opened requisition",
  "record.close": "Closed requisition",
  "field.select": "Selected field",
  "queue.tab": "Switched queue view",
  "queue.filter": "Filtered queue",
  "queue.search": "Searched queue",
  "admin.tab": "Opened admin section",
  "client.error": "Action failed in the browser",
} as const;

export type UiEvent = keyof typeof UI_EVENTS;

export const isUiEvent = (v: unknown): v is UiEvent => typeof v === "string" && Object.hasOwn(UI_EVENTS, v);

/** What an event may carry. Identifiers and control names only. */
export interface UiEventProps {
  requisitionId?: string;
  /** A field's schema id or row name ("dateOfBirth", "Diagnosis 2") — never its value. */
  field?: string;
  /** A control, tab or filter name ("approve", "verify", "needs_review"). */
  target?: string;
  /** How the action was taken: "click", "keyboard", "document". */
  via?: string;
  page?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Names, not prose: letters, digits and the punctuation schema/row names use
// ("Primary — Payer", "Diagnosis 2"). Anything longer or stranger is dropped.
const TOKEN = /^[A-Za-z0-9 _.:#()/—-]{1,60}$/;

/** Server-side: keeps only known properties in their allowed shapes; everything else is dropped. */
export function cleanProps(raw: unknown): UiEventProps {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: UiEventProps = {};
  if (typeof r.requisitionId === "string" && UUID.test(r.requisitionId)) out.requisitionId = r.requisitionId;
  for (const key of ["field", "target", "via"] as const) {
    const v = r[key];
    if (typeof v === "string" && TOKEN.test(v)) out[key] = v;
  }
  if (typeof r.page === "number" && Number.isInteger(r.page) && r.page > 0 && r.page < 10_000) out.page = r.page;
  return out;
}
