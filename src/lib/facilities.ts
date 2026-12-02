// Facility data access. SERVICE ROLE, SERVER ONLY.
//
// Same posture as profiles.ts and for the same reason: facilities has no
// write policy for `authenticated` (migration 0011/0014), so every write here
// is service-role by design. Callers are the super_admin-only routes under
// src/app/api/admin/facilities/**, which authorize first and call these
// functions to act.

import "server-only";
import { supabase } from "./supabase";
import type { CeSpecimenType, FacilityConfig } from "./types";

export interface AdminFacility {
  id: string;
  name: string;
  code: string;
  active: boolean;
  labConfig: FacilityConfig;
  createdAt: string;
  updatedAt: string;
  /**
   * Only present on the list route's response — merged in there from
   * lib/adminStats.ts's getFacilityBreakdown(), not fetched by this file.
   * getFacility()/createFacility()/updateFacility() never set it.
   */
  stats?: { todayIntake: number; exceptionRate: number | null };
}

interface FacilityRow {
  id: string;
  name: string;
  code: string;
  active: boolean;
  lab_id: number | null;
  primary_lab_id: number | null;
  master_integration_id: number;
  environment: string | null;
  order_facility_id: string | null;
  order_facility_external_code: string | null;
  order_facility_id_type: string;
  requisition_type: number;
  requisition_types: number[];
  requisition_status_code: string;
  /** Migration 0035. Null until a facility sets one. */
  accession_pattern: string | null;
  allow_deep_extract: boolean;
  scan_pages: number[] | null;
  extraction_notes: string | null;
  split_notes: string | null;
  send_ce: boolean;
  send_createorder: boolean;
  ce_emr_id: string | null;
  address_street: string | null;
  address_city: string | null;
  address_state: string | null;
  address_zip: string | null;
  ce_specimen_type: CeSpecimenType;
  ce_venipuncture: "Yes" | "No" | null;
  ce_source_tube: string | null;
  created_at: string;
  updated_at: string;
}

const FACILITY_SELECT =
  "id, name, code, active, lab_id, primary_lab_id, master_integration_id, environment, " +
  "order_facility_id, order_facility_external_code, order_facility_id_type, " +
  "requisition_type, requisition_types, requisition_status_code, " +
  "accession_pattern, allow_deep_extract, scan_pages, extraction_notes, split_notes, " +
  "send_ce, send_createorder, ce_emr_id, address_street, address_city, address_state, address_zip, " +
  "ce_specimen_type, ce_venipuncture, ce_source_tube, created_at, updated_at";

function toAdminFacility(row: FacilityRow): AdminFacility {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    active: row.active,
    labConfig: {
      labId: row.lab_id,
      masterIntegrationId: row.master_integration_id,
      environment: row.environment,
      primaryLabId: row.primary_lab_id,
      facilityId: row.order_facility_id,
      facilityExternalCode: row.order_facility_external_code,
      facilityIdType: row.order_facility_id_type,
      requisitionType: row.requisition_type,
      requisitionTypes: row.requisition_types,
      requisitionStatusCode: row.requisition_status_code,
      accessionPattern: row.accession_pattern,
      allowDeepExtract: row.allow_deep_extract,
      scanPages: row.scan_pages ?? null,
      extractionNotes: row.extraction_notes,
      splitNotes: row.split_notes,
      facilityName: row.name,
      sendCe: row.send_ce,
      sendCreateOrder: row.send_createorder,
      ceEmrId: row.ce_emr_id,
      addressStreet: row.address_street,
      addressCity: row.address_city,
      addressState: row.address_state,
      addressZip: row.address_zip,
      ceSpecimenType: row.ce_specimen_type,
      ceVenipuncture: row.ce_venipuncture,
      ceSourceTube: row.ce_source_tube,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function fail(context: string, error: { message: string } | null): never {
  throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

export async function listFacilities(): Promise<AdminFacility[]> {
  const { data, error } = await supabase().from("facilities").select(FACILITY_SELECT).order("name");
  if (error) fail("listFacilities", error);
  return (data as unknown as FacilityRow[]).map(toAdminFacility);
}

export async function getFacility(id: string): Promise<AdminFacility | undefined> {
  const { data, error } = await supabase()
    .from("facilities")
    .select(FACILITY_SELECT)
    .eq("id", id)
    .maybeSingle();
  if (error) fail("getFacility", error);
  return data ? toAdminFacility(data as unknown as FacilityRow) : undefined;
}

/**
 * `code` is written once and never changed after this. It becomes the prefix
 * on every requisition number the facility issues (migration 0013's
 * assign_requisition_number trigger reads it at insert time); changing it
 * later would split one facility's numbering across two prefixes with no way
 * to tell, from the number alone, that they are the same facility.
 */
export async function createFacility(input: { name: string; code: string }): Promise<AdminFacility> {
  const { data, error } = await supabase()
    .from("facilities")
    .insert({ name: input.name, code: input.code.toUpperCase() })
    .select(FACILITY_SELECT)
    .single();
  if (error) fail("createFacility", error);
  return toAdminFacility(data as unknown as FacilityRow);
}

export interface FacilityPatch {
  name?: string;
  active?: boolean;
  labConfig?: Partial<FacilityConfig>;
}

/** `code` is deliberately not patchable here — see createFacility's note. */
export async function updateFacility(id: string, patch: FacilityPatch): Promise<AdminFacility> {
  const columns: Record<string, unknown> = {};
  if (patch.name !== undefined) columns.name = patch.name;
  if (patch.active !== undefined) columns.active = patch.active;

  const cfg = patch.labConfig;
  if (cfg) {
    if (cfg.labId !== undefined) columns.lab_id = cfg.labId;
    if (cfg.primaryLabId !== undefined) columns.primary_lab_id = cfg.primaryLabId;
    if (cfg.masterIntegrationId !== undefined) columns.master_integration_id = cfg.masterIntegrationId;
    if (cfg.environment !== undefined) columns.environment = cfg.environment;
    if (cfg.facilityId !== undefined) columns.order_facility_id = cfg.facilityId;
    if (cfg.facilityExternalCode !== undefined) columns.order_facility_external_code = cfg.facilityExternalCode;
    if (cfg.facilityIdType !== undefined) columns.order_facility_id_type = cfg.facilityIdType;
    if (cfg.requisitionType !== undefined) columns.requisition_type = cfg.requisitionType;
    if (cfg.requisitionTypes !== undefined) columns.requisition_types = cfg.requisitionTypes;
    if (cfg.requisitionStatusCode !== undefined) columns.requisition_status_code = cfg.requisitionStatusCode;
    if (cfg.accessionPattern !== undefined) {
      // A pattern that does not compile would throw on the first upload,
      // inside split detection, long after the admin who typed it has gone.
      const raw = cfg.accessionPattern?.trim() || null;
      if (raw) {
        try {
          new RegExp(raw);
        } catch {
          fail("updateFacility", { message: `accession pattern is not a valid regular expression: ${raw}` });
        }
      }
      columns.accession_pattern = raw;
    }
    if (cfg.allowDeepExtract !== undefined) columns.allow_deep_extract = cfg.allowDeepExtract === true;
    if (cfg.scanPages !== undefined) columns.scan_pages = cfg.scanPages;
    if (cfg.extractionNotes !== undefined) columns.extraction_notes = cfg.extractionNotes?.trim() || null;
    if (cfg.splitNotes !== undefined) columns.split_notes = cfg.splitNotes?.trim() || null;
    if (cfg.sendCe !== undefined) columns.send_ce = cfg.sendCe === true;
    if (cfg.sendCreateOrder !== undefined) columns.send_createorder = cfg.sendCreateOrder === true;
    const text = (v: string | null | undefined) => v?.trim() || null;
    if (cfg.ceEmrId !== undefined) columns.ce_emr_id = text(cfg.ceEmrId);
    if (cfg.addressStreet !== undefined) columns.address_street = text(cfg.addressStreet);
    if (cfg.addressCity !== undefined) columns.address_city = text(cfg.addressCity);
    if (cfg.addressState !== undefined) columns.address_state = text(cfg.addressState)?.toUpperCase() ?? null;
    if (cfg.addressZip !== undefined) columns.address_zip = text(cfg.addressZip);
    if (cfg.ceSpecimenType !== undefined) columns.ce_specimen_type = cfg.ceSpecimenType;
    if (cfg.ceVenipuncture !== undefined) columns.ce_venipuncture = cfg.ceVenipuncture;
    if (cfg.ceSourceTube !== undefined) columns.ce_source_tube = text(cfg.ceSourceTube);
  }

  if (Object.keys(columns).length === 0) {
    const existing = await getFacility(id);
    if (!existing) fail("updateFacility", { message: "facility not found" });
    return existing;
  }

  const { data, error } = await supabase()
    .from("facilities")
    .update(columns)
    .eq("id", id)
    .select(FACILITY_SELECT)
    .maybeSingle();
  if (error) fail("updateFacility", error);
  if (!data) fail("updateFacility", { message: "facility not found" });
  return toAdminFacility(data as unknown as FacilityRow);
}

/**
 * The lab-submission config for one facility. What createOrderPayload.ts and
 * createOrderClient.ts read instead of facilityConfigFromEnv() — see the
 * wiring notes there for why the environment fallback was removed rather than
 * kept as a default.
 */
export async function facilityConfigFor(facilityId: string): Promise<FacilityConfig> {
  const facility = await getFacility(facilityId);
  if (!facility) fail("facilityConfigFor", { message: `no facility ${facilityId}` });
  return facility.labConfig;
}

/**
 * Blood 2, Tox 3, Infectious Disease 4, PGx 11 — see createOrderPayload.ts.
 *
 * Re-exported rather than declared here: this module is server-only, and the
 * admin UI needs the same legend. lib/requisitionTypes.ts is the one copy.
 */
export { REQUISITION_TYPE_LABELS } from "./requisitionTypes";
