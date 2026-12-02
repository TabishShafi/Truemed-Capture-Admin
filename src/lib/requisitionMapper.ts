// Translation between Postgres rows (snake_case, flattened) and the domain
// objects the rest of the app already uses (camelCase, nested).
//
// Isolated in its own module so db.ts stays a thin repository and the mapping
// is testable without a database connection. Nothing outside db.ts should
// import this.

import type {
  EngineReading,
  FieldResolution,
  PageRenderInfo,
  Requisition,
  RequisitionField,
  SourceInfo,
  SubmitOutcome,
} from "./types";

/** Shape of a row from `requisitions` (or the `requisition_queue` view). */
export interface RequisitionRow {
  id: string;
  facility_id: string;
  requisition_number: string | null;
  original_filename: string;
  file_path: string;
  mime_type: string;
  upload_id: string | null;
  sequence: number | null;
  total: number | null;
  page_from: number | null;
  page_to: number | null;
  page_renders: PageRenderInfo[] | null;
  processing_ms: number | null;
  /** Full rows only (migration 0033); the queue view does not carry it. */
  processing_started_at?: string | null;
  /** Full rows only (migration 0035). */
  deep_extract?: boolean | null;
  scanned_pages?: number[] | null;
  document_confidence: string | null;
  document_confidence_reason: string | null;
  engine_a_raw_response: unknown;
  engine_b_raw_response: unknown;
  status: Requisition["status"];
  engine_a_status: Requisition["engineAStatus"] | null;
  engine_b_status: Requisition["engineBStatus"] | null;
  engine_c_status: Requisition["engineCStatus"];
  engine_a_error: string | null;
  engine_b_error: string | null;
  engine_c_error: string | null;
  adjudicator_error: string | null;
  mark_audit: Requisition["markAudit"];
  approved_by: string | null;
  approved_at: string | null;
  final_payload: unknown;
  /** Queue view only (migration 0029); a full row derives it from final_payload. */
  submission_outcome?: SubmitOutcome | null;
  /** Queue view only (migration 0038). */
  patient_last?: string | null;
  patient_first?: string | null;
  patient_dob?: string | null;
  facility_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface FieldRow {
  id: string;
  requisition_id: string;
  section: string;
  name: string;
  field_type: RequisitionField["fieldType"];
  sort_order: number;
  engine_a: EngineReading | null;
  engine_b: EngineReading | null;
  engine_c: EngineReading | null;
  auto_status: RequisitionField["autoStatus"];
  flag_reason: string | null;
  suggestion: RequisitionField["suggestion"];
  highlight: RequisitionField["highlight"];
  field_resolutions?: ResolutionRow[] | null;
}

export interface ResolutionRow {
  id: string;
  field_id: string;
  resolved_value: string | boolean | null;
  resolved_source: FieldResolution["resolvedSource"];
  resolved_by: string | null;
  resolved_at: string;
}

const EMPTY_READING: EngineReading = { value: null, confidence: null };

/**
 * `source` is present only when one upload produced several requisitions.
 * Rebuilt from the flat columns; a null upload_id means a single-requisition
 * upload, which the UI renders as a plain row rather than a batch.
 */
function toSource(row: RequisitionRow): SourceInfo | null {
  if (!row.upload_id || row.sequence === null || row.total === null) return null;
  return {
    uploadId: row.upload_id,
    sequence: row.sequence,
    total: row.total,
    pageFrom: row.page_from ?? 1,
    pageTo: row.page_to ?? 1,
  };
}

/**
 * The queue view projects this out as a column so the listing never selects
 * final_payload; a full `requisitions` row has the blob and no column, so the
 * same value is read out of it here. One answer either way.
 */
function toSubmissionOutcome(row: RequisitionRow): SubmitOutcome | null {
  if (row.submission_outcome) return row.submission_outcome;
  // createorder's, else CE's: a facility sends to one of the two (0056, 0058).
  const payload = row.final_payload as { submission?: { outcome?: SubmitOutcome } | null; ce?: { submission?: { outcome?: SubmitOutcome } | null } | null } | null;
  return payload?.submission?.outcome ?? payload?.ce?.submission?.outcome ?? null;
}

export function toResolution(row: ResolutionRow): FieldResolution {
  return {
    id: row.id,
    resolvedValue: row.resolved_value,
    resolvedSource: row.resolved_source,
    // Column is NOT NULL, but a legacy row could predate that; never surface
    // an audit entry with no attributable author.
    resolvedBy: row.resolved_by ?? "unknown",
    resolvedAt: row.resolved_at,
  };
}

export function toField(row: FieldRow): RequisitionField {
  const resolutions = (row.field_resolutions ?? [])
    .map(toResolution)
    // Order is load-bearing: currentFieldValue takes the LAST resolution as
    // the effective value, so an unordered array would surface a superseded
    // correction as the current one.
    .sort((a, b) => a.resolvedAt.localeCompare(b.resolvedAt));

  return {
    id: row.id,
    section: row.section,
    name: row.name,
    fieldType: row.field_type,
    sortOrder: row.sort_order,
    engineA: row.engine_a ?? EMPTY_READING,
    engineB: row.engine_b ?? EMPTY_READING,
    engineC: row.engine_c ?? null,
    autoStatus: row.auto_status,
    flagReason: row.flag_reason ?? null,
    suggestion: row.suggestion ?? null,
    highlight: row.highlight ?? null,
    resolutions,
  };
}

export function toRequisition(row: RequisitionRow, fields: RequisitionField[]): Requisition {
  return {
    id: row.id,
    facilityId: row.facility_id,
    requisitionNumber: row.requisition_number ?? undefined,
    originalFilename: row.original_filename,
    filePath: row.file_path,
    mimeType: row.mime_type,
    source: toSource(row),
    pageRenders: row.page_renders,
    processingMs: row.processing_ms,
    processingStartedAt: row.processing_started_at ?? null,
    deepExtract: row.deep_extract ?? false,
    scannedPages: row.scanned_pages ?? null,
    // ?? null rather than left undefined: rows written before migration 0010
    // have no such column, and an undefined here would read as "not loaded" to
    // a consumer that only checks for null.
    documentConfidence: row.document_confidence ?? null,
    documentConfidenceReason: row.document_confidence_reason ?? null,
    engineARawResponse: row.engine_a_raw_response ?? null,
    engineBRawResponse: row.engine_b_raw_response ?? null,
    status: row.status,
    engineAStatus: row.engine_a_status ?? "pending",
    engineBStatus: row.engine_b_status ?? "pending",
    engineCStatus: row.engine_c_status,
    engineAError: row.engine_a_error,
    engineBError: row.engine_b_error,
    engineCError: row.engine_c_error,
    adjudicatorError: row.adjudicator_error,
    markAudit: row.mark_audit ?? null,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    submissionOutcome: toSubmissionOutcome(row),
    patientLast: row.patient_last ?? null,
    patientFirst: row.patient_first ?? null,
    patientDob: row.patient_dob ?? null,
    facilityName: row.facility_name ?? null,
    finalPayload: row.final_payload,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    fields: [...fields].sort((a, b) => a.sortOrder - b.sortOrder),
  };
}

/**
 * Domain patch to a column patch.
 *
 * Only keys actually present are emitted, so a partial update never blanks a
 * column the caller didn't mention. `requisitionNumber` is deliberately absent:
 * it is database-generated and must never be written by the app.
 */
export function toRequisitionColumns(patch: Partial<Requisition>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const set = (key: string, value: unknown) => {
    if (value !== undefined) out[key] = value;
  };

  set("original_filename", patch.originalFilename);
  set("file_path", patch.filePath);
  set("mime_type", patch.mimeType);
  set("page_renders", patch.pageRenders);
  set("processing_ms", patch.processingMs);
  set("processing_started_at", patch.processingStartedAt);
  set("deep_extract", patch.deepExtract);
  set("scanned_pages", patch.scannedPages);
  set("document_confidence", patch.documentConfidence);
  set("document_confidence_reason", patch.documentConfidenceReason);
  set("engine_a_raw_response", patch.engineARawResponse);
  set("engine_b_raw_response", patch.engineBRawResponse);
  set("status", patch.status);
  set("engine_a_status", patch.engineAStatus);
  set("engine_b_status", patch.engineBStatus);
  set("engine_c_status", patch.engineCStatus);
  set("engine_a_error", patch.engineAError);
  set("engine_b_error", patch.engineBError);
  set("engine_c_error", patch.engineCError);
  set("adjudicator_error", patch.adjudicatorError);
  set("mark_audit", patch.markAudit);
  set("approved_by", patch.approvedBy);
  set("approved_at", patch.approvedAt);
  set("final_payload", patch.finalPayload);
  set("created_at", patch.createdAt);

  // `source` is one object on the domain side and five columns here, so it
  // expands rather than mapping one-to-one.
  if (patch.source !== undefined) {
    out.upload_id = patch.source?.uploadId ?? null;
    out.sequence = patch.source?.sequence ?? null;
    out.total = patch.source?.total ?? null;
    out.page_from = patch.source?.pageFrom ?? null;
    out.page_to = patch.source?.pageTo ?? null;
  }

  return out;
}

/** Field list in the shape replace_requisition_fields() expects. */
export function toFieldsPayload(fields: RequisitionField[]): unknown[] {
  return fields.map((f) => ({
    id: f.id,
    section: f.section,
    name: f.name,
    field_type: f.fieldType,
    sort_order: f.sortOrder,
    engine_a: f.engineA,
    engine_b: f.engineB,
    engine_c: f.engineC,
    auto_status: f.autoStatus,
    flag_reason: f.flagReason,
    suggestion: f.suggestion,
    highlight: f.highlight,
    resolutions: f.resolutions.map((r) => ({
      id: r.id,
      resolved_value: r.resolvedValue,
      resolved_source: r.resolvedSource,
      resolved_by: r.resolvedBy,
      resolved_at: r.resolvedAt,
    })),
  }));
}
