// The outbound lab-order payload.
//
// Builds the body for
//   POST {CREATEORDER_API_BASE_URL}/api/{labId}/{masterIntegrationId}/{environment}/createorder
// from an approved requisition, following CREATE_ORDER_PAYLOAD.md.
//
// Server-only, like the client that sends it. Every facility value here is read
// from the environment, so in a browser this would quietly build a payload with
// the lab's identifiers missing — and the resulting body is a patient's record,
// which has no business being assembled anywhere the patient's own browser could
// reach. See createOrderClient.ts for the transmission half.
//
// Property names are CASE-SENSITIVE and emitted verbatim, including the spec's
// own misspellings and inconsistent casing — `MedicalNessity`, and the lowercase
// `prescribedMedications` / `testOption`. Those are not typos to fix here: the
// receiving system matches on them exactly, and "correcting" one is a silent
// rejection. Unknown nullable values are `null`, never `""` — with ONE
// exception: a field a reviewer explicitly marked missing goes out as `""`,
// because a human confirmed the box is blank (see valueReader).
//
// WHAT THIS FILE CAN AND CANNOT KNOW
//
// The payload draws on five sources. This system holds exactly one of them:
//
//   the document      every field under PatientInformation, PhysicianInformation,
//                     SpecimenInformation, BillingInformation, TestsInformation
//                     and ICD10CodesInformation — extracted, reviewed, approved.
//   facility config   MasterIntegrationId, PrimaryLabId, RequisitionType,
//                     FacilityId, FacilityExternalCode, RequisitionStatusCode.
//                     These live in the other system's `companies` table, per
//                     facility. There is no such table here, so they come from
//                     the environment and are NULL when unset.
//   reference tables  TestsInformation[].Code (catalog_entries.panel_code) and
//                     ICD10CodesInformation[].Description (icd10_codes). Neither
//                     table exists here.
//   the order row     ReferenceId / RecordId / CreatedDate — mapped from the
//                     requisition, which is this system's order row.
//   constants         IsUsernameBased false, FacilityIdType 'external',
//                     RelationshipToInsured 'Self' (when the subscriber is the
//                     patient), the deferred sections.
//
// Nothing missing is invented. A value this system cannot know is null, and
// every one of them is listed in the returned `missing` array so the gap is
// visible to whoever submits rather than being discovered by the lab. That
// matters most for the two reference-table lookups: a test sent with a panel
// NAME where the lab expects its own panel CODE is a rejected order, not a
// degraded one.

import "server-only";
import { currentFieldValue, droppedPolicies } from "./fieldHelpers";
import { findDate, formatDateTimeForDisplay } from "./dateNormalize";
import { EMAIL_ADDRESS, ICD10_CODE, isRealCalendarDate, validateFieldValue } from "./validators";
import type { Requisition, RequisitionField } from "./db";
import type { FacilityConfig } from "./types";

// Moved to types.ts (client-safe) because the admin panel's facility-detail
// form is typed against this shape. Re-exported here so nothing that already
// imports FacilityConfig from this file has to change.
export type { FacilityConfig } from "./types";
import type { TestMatch } from "./types";
import { icd10InformationFrom, testsInformationFrom } from "./compendiumPayload";
import { requisitionTypeFrom } from "./requisitionTypes";

// ---------------------------------------------------------------------------
// Transforms — the table in §3 of the spec
// ---------------------------------------------------------------------------

/**
 * Phrases that are a written ABSENCE, not a value.
 *
 * A form with "no email" in the email box is stating the patient has none;
 * passing the string on sends the lab a patient whose email address is the words
 * "no email". Matched whole and case-insensitively, so "Not Hispanic or Latino" —
 * a real ethnicity answer beginning with "not" — is untouched.
 */
const WRITTEN_ABSENCES = new Set([
  "no email", "no e-mail", "no phone", "no fax", "no address", "no insurance", "no dob",
  "none", "none given", "none listed", "none provided", "none on file",
  "not given", "not listed", "not provided", "not available", "not on file",
  "n/a", "na", "nil", "unknown", "unk", "refused", "declined",
  "nka", "nkda", "no known allergies", "no known drug allergies",
]);

/** `""`, undefined and written absences become null. Never an empty string. */
export function orNull(value: unknown): string | null {
  // resolved_value is jsonb; anything that is not a string is not a value.
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  return WRITTEN_ABSENCES.has(trimmed.toLowerCase()) ? null : trimmed;
}

/**
 * orNull for a NAME: trim-to-null and nothing else. "Do", "Na" and "Pa" are
 * surnames, and the absence list above deleted them from real orders.
 */
export function orNullName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * An email address, or null.
 *
 * Shape-checked rather than trusted: the box is free text on a paper form and
 * comes back holding whatever was written in it. An address the payer cannot
 * deliver to is worse than an absent one, because it looks like a working
 * contact.
 */
export function orNullEmail(value: string | null | undefined): string | null {
  const text = orNull(value);
  if (!text) return null;
  return EMAIL_ADDRESS.test(text) ? text : null;
}

/**
 * Male / Female, or null.
 *
 * The spec blocks submission on null, which is why this returns it rather than
 * guessing: a sex inferred from a name is exactly the kind of invented value the
 * extraction pipeline refuses to produce, and it must not appear here either.
 */
/** Male, Female or Unknown — the three values the integration guide lists. */
function mapGender(value: string | null): string | null {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "m" || v === "male") return "Male";
  if (v === "f" || v === "female") return "Female";
  if (v === "u" || v === "unknown") return "Unknown";
  return null;
}

export function mapYesNo(value: string | null): string | null {
  const v = (value ?? "").trim().toLowerCase();
  if (["yes", "y", "true", "1"].includes(v)) return "Yes";
  if (["no", "n", "false", "0"].includes(v)) return "No";
  return null;
}

/** Routine -> Normal, urgent -> URGENT, stat -> STAT; anything else Normal. */
function mapOrderType(priority: string | null): string {
  const v = (priority ?? "").trim().toLowerCase();
  if (v === "urgent") return "URGENT";
  if (v === "stat") return "STAT";
  return "Normal";
}

/**
 * MM/DD/YYYY -> YYYY-MM-DDT00:00:00, with no timezone.
 *
 * Routed through the same parser the review screen uses so that "7/24/26",
 * "07/24/2026" and "24 Jul 2026" all land on one shape — the engines transcribe
 * whatever is printed, which is correct for reading a document and useless to a
 * system expecting a date. Returns null rather than a guess when the text cannot
 * be read as a date at all, or is one the calendar does not have ("02/30/2020").
 *
 * The parser's two-digit-year pivot is tuned for COMPARISON, where "28" being
 * 2028 costs nothing. On the wire it is a birth year: a date already written on
 * a form cannot be in the future, so a pivoted year past today is the century
 * before. A DOB still ahead of today after that is not sent at all.
 */
export function toIsoDate(value: string | null, forDob = false): string | null {
  const text = orNull(value);
  const found = text ? findDate(text) : null;
  if (!found || !isRealCalendarDate(found.parts)) return null;
  const { month, day } = found.parts;
  let { year } = found.parts;
  const today = new Date();
  if (found.twoDigitYear && year > today.getFullYear()) year -= 100;
  if (forDob && new Date(year, month - 1, day) > today) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00`;
}

/**
 * Date + time -> YYYY-MM-DDTHH:MM:SS. Falls back to midnight when only a date.
 *
 * A time with no date, or a time the validator rejects, cannot be sent — and
 * neither is dropped quietly: both are reported through `missing`, since a
 * collection time a reviewer approved vanishing from the order is the kind of
 * gap the lab would otherwise be the first to notice.
 */
export function toIsoDateTime(date: string | null, time: string | null, missing: string[]): string | null {
  const day = toIsoDate(date);
  const clock = orNull(time);
  if (!clock) return day;
  if (!day) {
    missing.push("SpecimenInformation.DateOfCollection — a collection time was approved but no date");
    return null;
  }
  const validity = validateFieldValue("collectionTime", clock);
  if (!validity.valid) {
    missing.push(`SpecimenInformation.DateOfCollection — the approved collection time was dropped: ${validity.reason}`);
    return day;
  }
  const display = formatDateTimeForDisplay(clock, true);
  if (!display) return day;
  // formatDateTimeForDisplay renders a 12-hour clock; the wire wants 24-hour.
  const match = display.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
  if (!match) return day;
  let hour = Number(match[1]);
  const minute = match[2];
  const meridiem = match[3]?.toUpperCase();
  if (meridiem === "PM" && hour < 12) hour += 12;
  if (meridiem === "AM" && hour === 12) hour = 0;
  return `${day.slice(0, 10)}T${String(hour).padStart(2, "0")}:${minute}:00`;
}

/** A true UTC timestamp with milliseconds dropped — CreatedDate only. */
function toIso8601Z(iso: string): string {
  return `${new Date(iso).toISOString().slice(0, 19)}Z`;
}

/**
 * One written name into first and last.
 *
 * "Priya Patel" and "Patel, Priya" both give Priya / Patel. A single word is a
 * last name with no first — better than splitting one word across both fields,
 * and the receiving system requires both, so the gap is reported rather than
 * papered over.
 */
export function splitName(full: string | null): { first: string | null; last: string | null } {
  const name = orNullName(full);
  if (!name) return { first: null, last: null };

  if (name.includes(",")) {
    const [last, first] = name.split(",", 2);
    // "Patel, MD" is a surname wearing a credential, not Last, First — the
    // subscriber box is not run through stripCredentials.
    if (CREDENTIAL.test(first.trim())) return splitName(last);
    return { first: orNullName(first), last: orNullName(last) };
  }
  const parts = name.replace(/\s+/g, " ").split(" ");
  if (parts.length === 1) return { first: null, last: parts[0] };
  // Everything before the final word is the given name(s): "Mary Anne Smith".
  return { first: parts.slice(0, -1).join(" "), last: parts[parts.length - 1] };
}

/**
 * A credential as written after a name. Case-sensitive on purpose: the old
 * case-insensitive match deleted "Do" and "Pa" as surnames.
 */
const CREDENTIAL = /^(?:M\.?D\.?|D\.?O\.?|N\.?P\.?|P\.?A\.?(?:-C)?|R\.?N\.?|L\.?P\.?N\.?|D\.?P\.?M\.?|D\.?D\.?S\.?|Ph\.?D\.?)$/;
const TRAILING_CREDENTIAL = /[,\s]+(?:M\.?D\.?|D\.?O\.?|N\.?P\.?|P\.?A\.?(?:-C)?|R\.?N\.?|L\.?P\.?N\.?|D\.?P\.?M\.?|D\.?D\.?S\.?|Ph\.?D\.?)$/;

/** Titles and credentials, which are not part of either name. */
export function stripCredentials(value: string | null): string | null {
  let name = orNullName(value);
  if (!name) return null;
  // A title leads ("Dr. John Smith"); credentials trail, possibly several
  // ("Jane Roe, MD, PhD"), so those are peeled one at a time.
  name = name.replace(/^(?:Dr|Doctor|Mr|Mrs|Ms|Miss)\.?\s+/i, "");
  for (let previous = ""; previous !== name; ) {
    previous = name;
    name = name.replace(TRAILING_CREDENTIAL, "");
  }
  return orNullName(name.replace(/^[.,\s]+|[.,\s]+$/g, "").replace(/\s+/g, " "));
}

// ---------------------------------------------------------------------------
// Facility configuration
//
// FacilityConfig lives in types.ts (a form needs to import it from a client
// component). The values themselves come from lib/facilities.ts —
// facilityConfigFor(facilityId) reads the facilities table — not from here.
//
// This used to read CREATEORDER_* environment variables via
// facilityConfigFromEnv(), with a silent fallback to lab id 49 (Demo QA) when
// unset. That fallback was deleted rather than carried forward: it was
// defensible when one deployment meant one facility, and became actively
// dangerous the moment a second one existed — a facility whose lab id was
// never configured would silently address a real endpoint belonging to
// somebody else's lab. A missing value is now null, all the way through to
// `missing` below, which is a loud gap rather than a wrong answer.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Reading the approved requisition
// ---------------------------------------------------------------------------

/**
 * The reviewed value of a field, by canonical id.
 *
 * Reads the RESOLVED value — a reviewer's correction wins over what the engine
 * read, which is the entire point of the review step. Dynamic rows are matched
 * by their display name instead (`Primary — Plan`), since they have no canonical
 * id.
 *
 * `keep` decides what counts as a value: orNull for the contact fields, where
 * "none" is a written absence; orNullName for a name, where it is a surname.
 */
/**
 * The order's RequisitionType: the reviewed "Requisition Type" field. A record
 * extracted before that field existed has no row to fill, so it keeps the
 * facility's stored type (facilities.requisition_type, no longer edited).
 */
export function requisitionTypeOf(fields: RequisitionField[], config: Pick<FacilityConfig, "requisitionType">): number | null {
  if (!fields.some((f) => f.name === "requisitionType")) return config.requisitionType;
  return requisitionTypeFrom(valueReader(fields)("requisitionType"));
}

export function valueReader(fields: RequisitionField[]) {
  const byName = new Map<string, RequisitionField>();
  for (const f of fields) byName.set(f.name, f);

  return (name: string, keep: (value: unknown) => string | null = orNull): string | null => {
    const field = byName.get(name);
    if (!field) return null;
    const value = currentFieldValue(field);
    if (typeof value === "boolean") return value ? "Yes" : "No";
    // CONFIRMED ABSENT is not UNKNOWN. A reviewer who pressed "Mark as
    // missing" checked the document and attests the box is blank — that goes
    // out as "" so the receiving system sees an answered-empty field. null
    // stays reserved for values nobody has confirmed either way.
    const latest = field.resolutions[field.resolutions.length - 1];
    if (latest && latest.resolvedValue === null) return "";
    return keep(value);
  };
}

/** Rows of a dynamic section, in the order the reviewer sees them. */
export function sectionRows(fields: RequisitionField[], section: string): RequisitionField[] {
  return fields.filter((f) => f.section === section).sort((a, b) => a.sortOrder - b.sortOrder);
}

export interface BuiltPayload {
  payload: Record<string, unknown>;
  /**
   * Everything the payload could not carry, in words.
   *
   * Not part of the body — the body has to stay exactly the documented shape —
   * but stored beside it, because "this order is missing its panel codes" is
   * something the person submitting has to know BEFORE the lab tells them.
   */
  missing: string[];
}

/** What the approve/submit routes matched: null per list when that list is not in use. */
export interface OrderMatches { tests: TestMatch[] | null; diagnoses: TestMatch[] | null }

/**
 * `update`: the lab already accepted this order, so it goes as EventType "U"
 * under the same ReferenceId, carrying the accession the lab gave it.
 */
export function buildCreateOrderPayload(requisition: Requisition, config: FacilityConfig, matches: OrderMatches | null = null, update: { accessionNo: string | null } | null = null): BuiltPayload {
  const fields = requisition.fields;
  const read = valueReader(fields);
  const missing: string[] = [];

  const need = (value: unknown, what: string) => {
    if (value === null || value === undefined || (Array.isArray(value) && value.length === 0)) missing.push(what);
    return value;
  };

  // ---- Patient ------------------------------------------------------------
  const firstName = read("firstName", orNullName);
  const lastName = read("lastName", orNullName);
  const dateOfBirth = toIsoDate(read("dateOfBirth"), true);
  const gender = mapGender(read("sex", (v) => (typeof v === "string" ? v : null)));

  need(firstName, "PatientInformation.FirstName (required by the lab)");
  need(lastName, "PatientInformation.LastName (required by the lab)");
  need(dateOfBirth, "PatientInformation.DateOfBirth (required by the lab)");
  need(gender, "PatientInformation.Gender — Male, Female or Unknown; set it on the review screen");

  // ---- Provider -----------------------------------------------------------
  // The form carries one written provider name; the payload wants it split.
  // Credentials are stripped first so "MD" does not become the surname.
  const provider = splitName(stripCredentials(read("orderingProvider", orNullName)));
  need(provider.first, "PhysicianInformation.FirstName (required by the lab)");
  need(provider.last, "PhysicianInformation.LastName (required by the lab)");
  need(read("npi"), "PhysicianInformation.NPI (required by the lab)");

  // ---- Tests --------------------------------------------------------------
  //
  // Name only. The lab matches on ITS OWN panel code, which lives in the other
  // system's catalog_entries table — there is no catalog here, so Code carries
  // the name as a placeholder and the gap is reported. Sending a name where a
  // code is expected is a rejected order, not a degraded one.
  const testRows = sectionRows(fields, "Tests Ordered")
    .map((f) => orNull(currentFieldValue(f) as string | null))
    .filter((v): v is string => v !== null);

  // With a compendium the codes are the lab's own; the approve route has
  // already refused any row without a match. Without one, the name stands in
  // for the code and the gap is named below.
  const TestsInformation = matches?.tests ? testsInformationFrom(matches.tests) : testRows.map((name) => ({ Code: name, Name: name }));
  need(TestsInformation, "TestsInformation — no approved test is in the lab compendium");
  const leftOut = (matches?.tests ?? []).filter((m) => !m.match).map((m) => m.value.trim());
  if (leftOut.length) missing.push(`TestsInformation — not in the lab compendium, so not sent: ${leftOut.join(", ")}`);
  if (!matches?.tests && TestsInformation.length > 0) {
    missing.push(
      `TestsInformation[].Code — sent as the panel NAME for ${TestsInformation.length} test(s); ` +
        `the lab expects its own panel_code from catalog_entries, which this system does not hold`
    );
  }

  // ---- Diagnoses ----------------------------------------------------------
  //
  // A row reads "E11.9 Type 2 diabetes mellitus…" — the code is the leading
  // token and the rest is the printed description. Descriptions are supposed to
  // come from the icd10_codes table; the document's own wording is sent where it
  // has any, which is closer to right than null but is not the lab's text.
  // With the ICD-10 list loaded, every diagnosis carries its official
  // description and the approve route has refused any row it could not place.
  const ICD10CodesInformation = matches?.diagnoses ? icd10InformationFrom(matches.diagnoses) : sectionRows(fields, "Diagnosis Codes")
    .map((f) => orNull(currentFieldValue(f) as string | null))
    .filter((v): v is string => v !== null)
    .map((row) => {
      // The validator's shape, so "T36.0X5A" and "Z3A.X1" keep their X
      // placeholders. Anything else is passed through as the code so the lab
      // sees what was actually approved rather than a silently dropped row.
      const match = row.match(ICD10_CODE);
      if (!match) return { Code: row, Description: null };
      const code = match[1].toUpperCase();
      const description = orNull(match[2]);
      return {
        Code: code,
        // A "description" that is only the code again describes nothing.
        Description: description && description.toUpperCase() !== code ? description : null,
      };
    });
  if (!matches?.diagnoses && ICD10CodesInformation.some((d) => d.Description === null)) {
    missing.push(
      "ICD10CodesInformation[].Description — not printed beside every code on the document, and the " +
        "icd10_codes lookup table does not exist here"
    );
  }

  // ---- Billing ------------------------------------------------------------
  //
  // One entry per policy the reviewer approved. With no policies, a single entry
  // carrying only the billing type, exactly as §7.3 shows — the lab still needs
  // to be told how the order is paid for.
  const insuranceRows = sectionRows(fields, "Insurance");
  const policyNames = [
    ...new Set(
      insuranceRows
        .map((f) => f.name)
        .filter((name) => name.includes(" — "))
        .map((name) => name.split(" — ")[0])
    ),
  ].filter((policy) => !droppedPolicies(fields).has(policy)); // payers the reviewer removed

  const billingType = read("billingType");
  const emptyBilling = {
    InsuranceType: billingType,
    InsuranceProviderCode: null,
    InsuranceProviderName: null,
    InsuranceProviderAddress: null,
    InsuranceProviderCity: null,
    InsuranceProviderState: null,
    InsuranceProviderZipCode: null,
    InsuranceProviderContact: null,
    InsuranceGroupId: null,
    RelationshipToInsured: null,
    SubscriberFirstName: null,
    SubscriberLastName: null,
    SubscriberDateOfBirth: null,
    SubscriberGender: null,
    SubscriberPolicyNo: null,
    AccidentType: null,
    AccidentState: null,
    AccidentDate: null,
  };

  const BillingInformation =
    policyNames.length > 0
      ? policyNames.map((policy) => {
          const sub = (label: string) => read(`${policy} — ${label}`);
          const subscriberName = read(`${policy} — Subscriber`, orNullName);
          const subscriber = splitName(subscriberName);
          // "Self" is only known when the subscriber box is blank (the form's
          // way of saying the patient) or names the patient. Anyone else with no
          // relationship box read is a gap, not a Self.
          const letters = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z]/g, "");
          const subscriberIsPatient =
            !subscriberName ||
            (letters(subscriber.first) === letters(firstName) && letters(subscriber.last) === letters(lastName));
          const relationship = sub("Relationship") ?? (subscriberIsPatient ? "Self" : null);
          if (relationship === null) {
            missing.push(
              `BillingInformation[${policy}].RelationshipToInsured — the subscriber is not the patient and no relationship was read`
            );
          }
          return {
            ...emptyBilling,
            // The ticked payer type where the form has one; otherwise the fact
            // that a policy exists at all means this is insurance billing.
            InsuranceType: billingType ?? "Insurance",
            // "Payer" is the carrier and is what the lab wants here. "Plan" is
            // the product, and is the fallback for two reasons: the Azure
            // pipeline emits only a "Plan" row (its schema asks one question
            // where the single-engine schema asks two), and a requisition
            // approved before the schema change has only "Plan" stored.
            InsuranceProviderName: sub("Payer") ?? sub("Plan"),
            InsuranceGroupId: sub("Group #"),
            RelationshipToInsured: relationship,
            SubscriberFirstName: subscriber.first,
            SubscriberLastName: subscriber.last,
            SubscriberDateOfBirth: toIsoDate(sub("Subscriber DOB")),
            SubscriberPolicyNo: sub("Policy #"),
          };
        })
      : [{ ...emptyBilling, InsuranceType: billingType ?? "Client Bill" }];

  if (!billingType) {
    missing.push(
      `BillingInformation[].InsuranceType — no billing box was read on the document, defaulted to ` +
        `"${policyNames.length > 0 ? "Insurance" : "Client Bill"}"`
    );
  }
  missing.push("BillingInformation[].InsuranceProviderCode — requires the payer table this system does not hold");

  // ---- Medications and allergies -----------------------------------------
  //
  // Shapes from the integration guide (§9): MedicationInformation elements are
  // { MedicationCode, MedicationName, Dosage, Consideration } and
  // OrderDrugAllergies { DrugCode, DrugDescription }. The codes are the lab's
  // own and come from onboarding, which this system does not hold — so they go
  // out null and the gap is named, rather than guessed. "Atorvastatin 20 mg"
  // splits at the first number into name and dosage.
  const MedicationInformation = sectionRows(fields, "Medications")
    .map((f) => orNull(currentFieldValue(f) as string | null))
    .filter((v): v is string => v !== null)
    .map((row) => {
      const at = row.search(/\s\d/);
      return {
        MedicationCode: null,
        MedicationName: at > 0 ? row.slice(0, at).trim() : row,
        Dosage: at > 0 ? row.slice(at).trim() : null,
        Consideration: null,
      };
    });
  const OrderDrugAllergies = sectionRows(fields, "Allergies")
    .map((f) => orNull(currentFieldValue(f) as string | null))
    .filter((v): v is string => v !== null)
    .map((row) => ({ DrugCode: null, DrugDescription: row }));
  if (MedicationInformation.length > 0) missing.push("MedicationInformation[].MedicationCode — the lab's medication codes come from onboarding; sent by name only");
  if (OrderDrugAllergies.length > 0) missing.push("OrderDrugAllergies[].DrugCode — the lab's drug codes come from onboarding; sent by description only");

  // ---- Accession ----------------------------------------------------------
  //
  // The lab assigns it. Null on a new order, as the guide says (§4); on an
  // update, the accession the lab returned when it accepted the order, so the
  // specimen identifier stays the same.
  const accessionNo = update?.accessionNo ?? null;

  // ---- Facility config ----------------------------------------------------
  if (config.labId === null) missing.push("Lab ID (URL) — set it in this facility's configuration; the lab rejects the call without it");
  if (config.masterIntegrationId === null) missing.push("MasterIntegrationId — set it in this facility's configuration");
  if (config.environment === null) missing.push("Environment (URL) — set it in this facility's configuration (dev/qa/uat/prod)");
  if (config.facilityId === null) missing.push("FacilityInformation.FacilityId — set it in this facility's configuration (the facility's EMR ID)");
  const requisitionType = requisitionTypeOf(fields, config);
  if (requisitionType === null) missing.push("RequisitionType — set Requisition Type on the review screen (Blood, Tox, Infectious Disease or PGx)");

  const payload = {
    // "N" creates the order; "U" updates the one the lab already accepted,
    // matched on this same ReferenceId (guide §4).
    EventType: update ? "U" : "N",
    ReferenceId: requisition.id,
    RecordId: requisition.id,
    AccessionNo: accessionNo,
    MasterIntegrationId: config.masterIntegrationId,
    PrimaryLabId: config.primaryLabId,
    RequisitionType: requisitionType,
    CreatedDate: toIso8601Z(requisition.createdAt),
    CollectedBy: read("collectedBy"),
    ShippingTrackingNumber: null,
    ReflexConfirmation: null,
    FacilityInformation: {
      FacilityId: config.facilityId,
      FacilityExternalCode: config.facilityExternalCode,
      FacilityIdType: config.facilityIdType,
    },
    PatientInformation: {
      FirstName: firstName,
      LastName: lastName,
      DateOfBirth: dateOfBirth,
      Address1: read("patientAddress"),
      Address2: null,
      City: read("patientCity"),
      State: read("patientState"),
      ZipCode: read("patientZip"),
      County: read("patientCounty"),
      PhoneNumber: read("patientPhone"),
      MobileNumber: null,
      // Shape-checked: this box is free text on paper and routinely holds a note
      // rather than an address.
      Email: orNullEmail(read("patientEmail")),
      Gender: gender,
      Race: read("race"),
      Ethnicity: read("ethnicity"),
      // Deliberately null: the v1 decision is to send required fields only, and
      // these are identifiers this pipeline has no reason to be moving around.
      SocialSecurityNumber: null,
      DrivingLicenceIDNumber: null,
      PassportNumber: null,
      Weight: null,
      Height: null,
      ExternalID: null,
    },
    PhysicianInformation: {
      FirstName: provider.first,
      LastName: provider.last,
      NPI: read("npi"),
      Email: orNullEmail(read("providerEmail")),
      // We always send an email rather than a username.
      IsUsernameBased: false,
    },
    // No collector person record: the collector's name travels in
    // SpecimenInformation, which is what the lab reads for Blood.
    CollectorInformation: null,
    SpecimenInformation: {
      // Project One parses this as a JSON array in a string — '["SST/Serum"]'
      // per their blood sample; a bare "EDTA/Whole Blood" failed with
      // "Unexpected character encountered while parsing value: E" (2026-11-09).
      SpecimenType: JSON.stringify(read("specimenType") ? [read("specimenType")] : []),
      // Also a JSON array in a string, one entry per panel, with the body site
      // in specimenTypeOther (Project One, 2026-11-09). "" when there is no
      // site, as in their blood sample.
      SpecimenSource: read("specimenSite")
        ? JSON.stringify(TestsInformation.map((t) => ({ PanelCode: t.Code, SpecimenTypeName: read("specimenType") ?? "", specimenTypeOther: read("specimenSite") })))
        : "",
      DateOfCollection: toIsoDateTime(read("collectionDate"), read("collectionTime"), missing),
      ReceivedDate: null,
      CollectorName: read("collectorName"),
      CollectedBy: read("collectedBy"),
      OrderType: mapOrderType(read("orderPriority")),
      OrderTypeStatus: null,
      IsStatOrder: mapYesNo(read("statOrder")),
      IsFasting: null,
      // The reference implementation sends null here because its order form does
      // not collect it. These requisitions DO carry a pregnancy box, so the read
      // value is sent — real data in a field the schema already defines beats a
      // null, and it is flagged in the handover notes as a deviation to confirm.
      IsPregnant: mapYesNo(read("pregnant")),
    },
    TestsInformation,
    BillingInformation,
    ICD10CodesInformation,
    MedicationInformation,
    // ---- Deferred sections, casing preserved exactly as the spec writes it,
    // misspelling included. See §5.
    prescribedMedications: null,
    MedicalNessity: null,
    testOption: [],
    ToxMedicalNessity: [],
    PocInformation: null,
    OrderDrugAllergies,
    PatientSignature: null,
    PatientSignatureType: null,
    PhysicianSignature: null,
    PhysicianSignatureType: null,
    RequisitionStatusCode: config.requisitionStatusCode,
  };

  return { payload, missing };
}

/** The URL the payload would be POSTed to, or null when unconfigured. */
export function createOrderUrl(config: FacilityConfig): string | null {
  const base = orNull(process.env.CREATEORDER_API_BASE_URL ?? null);
  if (!base || config.labId === null || config.masterIntegrationId === null || !config.environment) return null;
  return `${base.replace(/\/$/, "")}/api/${config.labId}/${config.masterIntegrationId}/${config.environment}/createorder`;
}
