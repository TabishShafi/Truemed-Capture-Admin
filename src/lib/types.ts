// Pure type definitions shared between server (db.ts, routes) and client (page.tsx).
// No Node built-ins here — this file must be safe to import from client components.

export type EngineStatus = "pending" | "success" | "error";
export type RequisitionStatus =
  | "processing"
  | "auto"
  | "review"
  | "exception"
  | "sent";
export type FieldType = "text" | "checkbox" | "date" | "select";
/**
 * "match"    — every engine that ran agreed.
 * "majority" — 2 of 3 agreed. Counts as verified (per the configured
 *              majority-wins rule) but is shown distinctly so a reviewer can
 *              still see that one engine disagreed.
 * "mismatch" — no two engines agreed; a human must resolve it.
 */
export type AutoStatus = "match" | "majority" | "mismatch" | "engine_error";
export type ResolvedSource = "engine_a" | "engine_b" | "engine_c" | "manual";

/**
 * Where on the page Reducto says a value came from, and how sure it was.
 *
 * This is the whole trust signal for the single-engine pipeline, so it is
 * stored per field rather than derived at display time. A field with no
 * citation is not "probably fine" — it means the extractor produced a value it
 * could not point at, which is exactly the case a reviewer has to see.
 */
export interface Citation {
  /** 1-based page the value was read from; null when Reducto didn't say. */
  pageNumber: number | null;
  /** Normalized [x, y, width, height], 0–1 of the page. Null when absent. */
  bbox: { left: number; top: number; width: number; height: number } | null;
  /**
   * TEXT FROM THE PAGE — what the parser actually read at this location,
   * trimmed for display.
   *
   * The word "quote" is load-bearing: whatever is in here has to be something a
   * reviewer could find printed on the document. It was briefly not. Reducto
   * sends two strings with every citation and the wrong one was stored:
   *
   *   citations[].content              a sentence REDUCTO WROTE describing where
   *                                    it looked ("the handwritten code on the
   *                                    blank line beneath the listed options").
   *                                    Those words appear nowhere on the paper.
   *                                    Now in `locationNote` below.
   *   citations[].parentBlock.content  the parsed text of that region of the
   *                                    page. This is the quote.
   *
   * Granularity differs by engine and is worth knowing when comparing them:
   * LandingAI grounds to the VALUE'S OWN character span, so its quote is tight,
   * while Reducto's parent block can be a whole section — a panel heading plus
   * every organism printed under it. Both are real page text; one is narrower.
   */
  quote: string | null;
  /**
   * The extractor's own DESCRIPTION of where it looked — not page text.
   *
   * Genuinely useful and genuinely not a quote, which is the whole reason it has
   * its own field: it tells a reviewer where to look on a dense form, which a
   * block of transcribed text does not. It must never be presented as an
   * excerpt from the document, because then a reviewer checking a value against
   * "the source" would be checking the extractor against itself.
   *
   * Reducto only so far. Null elsewhere.
   */
  locationNote?: string | null;
  /**
   * The extractor's own confidence in THIS FIELD, as a word — "high" / "low".
   *
   * Separate from EngineReading.confidence, which is a number, because Reducto
   * reports no numbers here: `confidence` and `granular_confidence` on the
   * citation are null, and `granular_confidence.extract_confidence` /
   * `.parse_confidence` on the parent block are null too. The only confidence
   * that arrives is this word.
   *
   * IT COMES FROM THE FIELD ENVELOPE, alongside `value` and `citations` — NOT
   * from anywhere inside the citation. That distinction was got wrong once and
   * is worth stating: `citation.parentBlock.confidence` also holds a word, but
   * it is the PARSE block's confidence in having read that region of the page,
   * and on a real response it was "low" for every field on the document while
   * the field-level rating was "high" for each one. Reading the block's word
   * would tell a reviewer the opposite of what the extractor actually said.
   *
   * Kept as the word rather than converted. Deciding that "low" means 0.2 would
   * invent a precision the vendor never claimed and then feed it into a
   * threshold — a fabricated number silently deciding whether a human sees the
   * field. The word is displayed as the word.
   *
   * Optional: the Azure engines have no equivalent, and LandingAI reports no
   * confidence of any kind.
   */
  confidenceLabel?: string | null;
  /**
   * Reducto's one-word justification for that rating — "direct" where it read
   * the value straight off the page.
   *
   * Short by construction, so it goes in the tooltip rather than on screen: a
   * reviewer wants to know WHY a field is rated high before overriding it, and
   * "direct" versus anything else is the difference between a transcription and
   * an inference.
   */
  confidenceReason?: string | null;
}

export interface EngineReading {
  value: string | boolean | null;
  confidence: number | null;
  bbox?: unknown;
  /**
   * Reducto only. The Azure engines have no equivalent — Engine B carries a
   * bbox but no quoted source text, and the vision engines carry neither.
   */
  citation?: Citation | null;
  /**
   * Tests Ordered only: which panel the test goes out under. Set at extraction to
   * the heading the test is printed under on the form ("HEMATOLOGY"), and replaced
   * by the reviewer's pick from the panel dropdown. A hint, matched by withPanel().
   */
  panel?: string | null;
}

export interface FieldResolution {
  id: string;
  // null = human explicitly confirmed this field is genuinely absent on the
  // document (distinct from "not yet resolved", which has no resolution at all).
  resolvedValue: string | boolean | null;
  resolvedSource: ResolvedSource;
  resolvedBy: string;
  resolvedAt: string;
}

export interface CandidateEvidence {
  candidate: string;
  engine: string;
  foundInOcr: boolean;
  wordConfidence: number | null;
  pageNumber: number | null;
}

/**
 * A tiebreak suggestion for a field the engines couldn't agree on.
 *
 * Advisory only — it does NOT feed consensus and never changes autoStatus.
 * The field stays flagged for a human; this just gives them a starting point
 * and the evidence behind it.
 */
export interface FieldSuggestion {
  value: string | null;
  reasoning: string;
  evidence: CandidateEvidence[];
  /**
   * For a 2-of-3 majority: does the independent re-read back the winning
   * reading? true = confirmed, false = the re-read contradicts a field that
   * was auto-resolved without a human. null = there was no consensus to
   * confirm (a 3-way split).
   */
  agreesWithConsensus: boolean | null;
}

/** Where a field's value sits on the page. See highlightResolver.ts. */
export interface FieldHighlight {
  regions: Array<{ pageNumber: number; polygon: number[] }>;
  /**
   * How the position was decided. "unique" — the value appears once.
   * "label" — several occurrences, this one is nearest a matching label.
   * "first" — several occurrences and no label near any; a guess.
   */
  basis: "label" | "unique" | "first";
  labelDistance: number | null;
}

/** Ticked checkboxes versus what the engines reported. See selectionMarks.ts. */
export interface MarkAudit {
  totalMarks: number;
  selectedMarks: number;
  /**
   * ICD-10-shaped options printed beside a checkbox when NONE is ticked — the
   * signature of mark detection failing rather than of a blank grid. See
   * selectionMarks.ts.
   */
  codeGridWithNoTicks?: number;
  markedButNotReported: string[];
  reportedButNotMarked: string[];
}

export interface RequisitionField {
  id: string;
  section: string;
  name: string;
  fieldType: FieldType;
  sortOrder: number;
  engineA: EngineReading;
  engineB: EngineReading;
  /** Optional third vote. Null when no third deployment is configured, and on records predating it. */
  engineC: EngineReading | null;
  autoStatus: AutoStatus;
  /**
   * Why a single-engine field was flagged, in words a reviewer can act on
   * ("Reducto couldn't point to this on the page"). Null on the Azure
   * pipeline, where the reason IS the disagreement and the engine readings
   * shown beside it say everything.
   */
  flagReason: string | null;
  /** Present only on unresolved fields where the tiebreaker ran. */
  suggestion: FieldSuggestion | null;
  /**
   * Resolved at extraction from the OCR word positions, not from any engine's
   * own bounding box. Null means the value isn't in the OCR text — which the
   * reviewer is told, rather than being shown nothing.
   */
  highlight: FieldHighlight | null;
  resolutions: FieldResolution[];
}

/** Where a requisition came from when one uploaded PDF held several. */
export interface SourceInfo {
  /** Shared by every requisition produced from the same upload. */
  uploadId: string;
  /** 1-based position within that upload. */
  sequence: number;
  /** How many requisitions the upload produced in total. */
  total: number;
  /** Inclusive 1-based page range within the original file. */
  pageFrom: number;
  pageTo: number;
}

export interface PageRenderInfo {
  pageNumber: number;
  fullWidth: number;
  fullHeight: number;
  cropX: number;
  cropY: number;
  cropWidth: number;
  cropHeight: number;
}

/**
 * Per-requisition field counts, aggregated in the database.
 *
 * The queue needs "12 of 14 matched" but not the fields themselves, and it
 * polls every three seconds — shipping every field to compute three numbers
 * was the most expensive thing the old store did. Absent on a full
 * getRequisition, where the real fields are present and can be counted.
 */
export interface FieldSummary {
  total: number;
  matched: number;
  conflicts: number;
  resolved: number;
}

/**
 * engine_a_error of an upload whose requisition boundaries could not be found
 * twice over (api/requisitions/route.ts). Such a row cannot be retried — the
 * file itself has to be re-scanned or split by hand — so both the retry route
 * and the queue's Retry button key on this exact text.
 */
export const BOUNDARY_ERROR = "Requisition boundaries could not be detected — check the scan and upload it again, or split it into one file per patient";

/** One panel or test of a performing lab's compendium — see lib/compendium.ts. */
export interface CompendiumItem {
  /** "icd10": an ICD-10-CM code (lib/icd10.ts); labName is then "ICD-10-CM". */
  kind: "panel" | "test" | "icd10";
  labId: string;
  labName: string;
  name: string;
  /** The code sent to the lab. Null only for a panel the lab lists without one. */
  code: string | null;
  /** A panel's member tests — what is sent when the panel itself has no code. */
  tests?: { code: string; name: string }[];
  /** For a test: the panel it was listed under. */
  panelName?: string;
  /** For a test: that panel's code — CE looks the panel up by it. Null for a panel listed without one. */
  panelCode?: string | null;
  /** For a test: every panel of its lab that lists it, file order. withPanel() chooses among them. */
  panels?: { name: string; code: string | null }[];
}

/** A "Tests Ordered" row against the facility's compendium. */
export interface TestMatch {
  fieldId: string;
  value: string;
  /** Which list the row was matched against — decides what the picker searches. */
  domain?: "tests" | "icd10";
  match: CompendiumItem | null;
  /** Closest items when unmatched, best first, for the reviewer to pick from. */
  candidates: CompendiumItem[];
}

export interface Requisition {
  id: string;
  /**
   * The facility this requisition belongs to. Required — every row has one
   * (requisitions.facility_id is NOT NULL, migration 0013) — and set exactly
   * once, at insert. Never appears in toRequisitionColumns()'s patch map: a
   * requisition that could be re-patched into a different facility is a
   * patient record that could be moved to a different tenant.
   */
  facilityId: string;
  /**
   * Human-facing identifier ("R-00042"), assigned on insert and never reused.
   * Distinct from `id` (an opaque uuid): this is what a reviewer reads, says
   * on the phone, and writes on a note. Filenames can't do that job — one PDF
   * can hold twenty requisitions, and its name says nothing about which.
   *
   * Optional on the type for records created before numbering existed.
   */
  requisitionNumber?: string;
  originalFilename: string;
  filePath: string;
  mimeType: string;
  /** Null for uploads that produced exactly one requisition the old way. */
  source: SourceInfo | null;
  /**
   * Cached page renders for PDFs, saved during extraction so click-to-
   * highlight needs no rendering at view time. Null for image uploads (the
   * original is displayed directly) and for anything extracted before
   * caching existed.
   */
  pageRenders: PageRenderInfo[] | null;
  /**
   * Why the tiebreak produced no suggestions, when it was supposed to.
   * Null both when it succeeded and when there was nothing to adjudicate.
   *
   * Recorded because the alternative is indistinguishable from "the model had
   * nothing to add" — a reviewer sees plain engine readings either way and has
   * no idea a step was skipped.
   */
  adjudicatorError?: string | null;
  /** Advisory checkbox cross-check; changes no field and blocks no approval. */
  markAudit?: MarkAudit | null;
  /** Wall-clock milliseconds both engines took. Null until extraction finishes. */
  processingMs: number | null;
  /**
   * When the current extraction began (insert or last retry). What separates
   * a row genuinely mid-extraction from one a server restart abandoned — see
   * migration 0033 and the sweep in src/instrumentation.ts. Optional: null on
   * rows predating the column, and absent from the queue view.
   */
  processingStartedAt?: string | null;
  /**
   * Whether this record was extracted with Deep Extract (deepScan.ts), so a
   * retry re-runs it the way it was first run rather than the env default.
   * Reducto only; false elsewhere.
   */
  deepExtract?: boolean;
  /**
   * The extractor's confidence in the WHOLE extraction, where it reports one.
   *
   * Reducto only. Null on the other pipelines, and null means "this engine
   * offers no such assessment" rather than "confidence unknown" — so the UI
   * renders nothing rather than an empty or neutral badge.
   *
   * `documentConfidenceReason` is the useful half: a sentence naming which
   * values were read directly and which the extractor treated as blank,
   * redacted or absent. That is the only signal in this system that separates
   * "the form leaves this empty" from "I could not read this", and it names
   * fields, so it is patient information.
   */
  documentConfidence?: string | null;
  documentConfidenceReason?: string | null;
  status: RequisitionStatus;
  engineAStatus: EngineStatus;
  engineBStatus: EngineStatus;
  engineCStatus: EngineStatus | null;
  engineAError: string | null;
  engineBError: string | null;
  engineCError: string | null;
  engineARawResponse: unknown;
  engineBRawResponse: unknown;
  approvedBy: string | null;
  approvedAt: string | null;
  /**
   * What happened when the approved order was handed to the lab — see
   * SubmitOutcome. `status: "sent"` alone says only that a reviewer approved;
   * this says whether the lab actually holds the order. Null until an
   * approval has recorded an attempt. Optional on the type because the
   * pipeline builds records before any of that has happened; the mapper
   * always sets it.
   */
  submissionOutcome?: SubmitOutcome | null;
  /**
   * Queue listings only (migration 0038): the CURRENT value of the patient's
   * name and DOB fields (latest resolution, else the primary read), so a row
   * can be identified by patient rather than filename. Null until extraction
   * has produced them, and absent on a full record, which has the fields.
   */
  patientLast?: string | null;
  patientFirst?: string | null;
  patientDob?: string | null;
  /** Queue listings only: the owning facility's name, for a super_admin's cross-facility view. */
  facilityName?: string | null;
  finalPayload: unknown;
  createdAt: string;
  updatedAt: string;
  fields: RequisitionField[];
  /**
   * The pages the extractor was given, when fewer than the document's (lib/
   * scanPages.ts). null = every page. Fixed at upload so a retry repeats it,
   * and shown on the viewer's page badge.
   */
  scannedPages: number[] | null;
  /**
   * Every "Tests Ordered" row matched against the facility's lab compendium,
   * and every "Diagnosis Codes" row against the ICD-10 list. Added by
   * GET /api/requisitions/[id] only; null when neither list is in use.
   */
  compendium?: TestMatch[] | null;
  /** COMPENDIUM_GATE=1: an unmatched row blocks approval. Off, it is only shown. */
  compendiumEnforced?: boolean;
  /** Present on queue listings only; see FieldSummary. */
  fieldSummary?: FieldSummary;
}

/**
 * What happened when the approved order was sent to the lab.
 *
 *   sent            the lab accepted it (2xx)
 *   rejected        the lab answered and refused it — certainly NOT created
 *   failed          the request errored or timed out — created or not is UNKNOWN
 *   blocked         we refused to send: the payload lacks something the lab requires
 *   not_configured  no endpoint or credentials
 *   dry_run         everything checked out, but transmission is switched off
 *
 * The distinction between `rejected` and `failed` is the one that matters
 * operationally: a rejection is safe to fix and resend, a failure has to be
 * checked against the lab first or it risks a duplicate order for the patient.
 */
export type SubmitOutcome =
  | "sent"
  | "rejected"
  | "failed"
  | "blocked"
  | "not_configured"
  | "dry_run";

/** One attempt at handing an approved requisition to the lab. */
export interface CreateOrderSubmission {
  outcome: SubmitOutcome;
  /** Where it went, or would have gone. Never carries credentials. */
  url: string | null;
  attemptedAt: string;
  httpStatus: number | null;
  /** The lab's response body, parsed when it was JSON, truncated when not. */
  response: unknown;
  error: string | null;
  /** Why nothing was sent. Empty when a request was actually made. */
  blockedBy: string[];
  /** "N" for a new order, "U" for an update of one the lab accepted. Absent on records made before updates existed. */
  eventType?: "N" | "U";
  /** What the lab returned on acceptance: its accession/requisition ids and its order id. Kept for reconciliation. */
  requisitionIdentifiers?: string[];
  uniqueIdentifier?: number | null;
  /** CE only: the lab's own record id ("CSB-0007957"). */
  labRecordId?: string | null;
}

/**
 * A facility's lab-submission settings.
 *
 * Was defined in createOrderPayload.ts, which is server-only — moved here
 * (safe to import from client components, per the file's own header comment)
 * because the admin panel's facility-detail screen renders a form typed
 * against this shape. createOrderPayload.ts re-exports it so its own callers
 * are unaffected.
 *
 * See supabase/migrations/0011_facilities.sql for where each field lives on
 * the facilities table, and lib/facilities.ts for the row mapping.
 */
export interface FacilityConfig {
  labId: number | null;
  masterIntegrationId: number | null;
  environment: string | null;
  primaryLabId: number | null;
  facilityId: string | null;
  facilityExternalCode: string | null;
  facilityIdType: string;
  /**
   * No longer edited: each requisition carries its own "Requisition Type"
   * field. Only a record extracted before that field existed still goes out
   * with this (requisitionTypeOf in createOrderPayload.ts).
   */
  requisitionType: number;
  /**
   * No longer edited or read for routing (see requisitionType above).
   */
  requisitionTypes: number[];
  requisitionStatusCode: string | null;
  /**
   * Capture settings that ride on the same object because it is the one the
   * admin screen edits and the facilities PATCH route passes through whole.
   * Both are optional on the type so older callers building a config are
   * unaffected; the mapper always sets them. See migration 0035.
   */
  /** Regex for this facility's lab accession on the specimen sticker; null = built-in default. */
  accessionPattern?: string | null;
  /** Whether uploads from this facility may opt into Deep Extract. Default true. */
  allowDeepExtract?: boolean;
  /** Facility default for which pages of a requisition the extractor reads (lib/scanPages.ts); null = all. */
  scanPages?: number[] | null;
  /** Facility guidance appended to the extraction prompt (migration 0053); null = none. */
  extractionNotes?: string | null;
  /** Facility guidance appended to the batch-split instructions (migration 0055); null = none. */
  splitNotes?: string | null;
  // ---- The CE order API (migration 0052; lib/ceOrderPayload.ts) ----------
  /** The facility's name, read-only here — CE sends it as FacilityName. */
  facilityName?: string;
  /** Which of Project One's two order APIs this facility's orders go to. Both default on. */
  sendCe?: boolean;
  sendCreateOrder?: boolean;
  /** The facility's EMR ID in CE — not the same id as `facilityId` (createorder). */
  ceEmrId?: string | null;
  addressStreet?: string | null;
  addressCity?: string | null;
  addressState?: string | null;
  addressZip?: string | null;
  /** Defaults for CE specimen values; a value read off the requisition wins. */
  ceSpecimenType?: CeSpecimenType;
  ceVenipuncture?: "Yes" | "No" | null;
  ceSourceTube?: string | null;
}

/** Who collects the specimen, in CE's words. */
export type CeSpecimenType = "facility" | "pickup" | "lab";
