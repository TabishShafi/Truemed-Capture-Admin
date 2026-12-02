// Field-level validation (README §2's validator layer).
//
// Motivation, from a real run: Document Intelligence returned "Tt" as the
// patient's State at 58% confidence, which then competed as an equal vote
// against "TEXAS" and "TX" and left the field with no consensus. "Tt" is not
// a state — no amount of instructing the OCR is needed to know that, and
// Query Fields cannot be instructed anyway.
//
// So values are checked locally against what each field can actually contain.
// A value that fails is not deleted — the reviewer still sees exactly what
// each engine read — it is simply barred from forming AGREEMENT, so two
// engines can't auto-verify a field on a value that is impossible.

import { readSelectionMarks, findDate } from "./dateNormalize";
import { requisitionTypeFrom } from "./requisitionTypes";

export interface ValidationResult {
  valid: boolean;
  /** Why it failed, shown to the reviewer. Absent when valid. */
  reason?: string;
}

const VALID: ValidationResult = { valid: true };

const US_STATE_CODES = new Set([
  "AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD",
  "MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC",
  "SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","DC","PR","VI","GU","AS","MP",
]);

const US_STATE_NAMES = new Set([
  "alabama","alaska","arizona","arkansas","california","colorado","connecticut","delaware","florida",
  "georgia","hawaii","idaho","illinois","indiana","iowa","kansas","kentucky","louisiana","maine",
  "maryland","massachusetts","michigan","minnesota","mississippi","missouri","montana","nebraska",
  "nevada","new hampshire","new jersey","new mexico","new york","north carolina","north dakota","ohio",
  "oklahoma","oregon","pennsylvania","rhode island","south carolina","south dakota","tennessee","texas",
  "utah","vermont","virginia","washington","west virginia","wisconsin","wyoming",
  "district of columbia","puerto rico",
]);

/**
 * NPI check digit, per the CMS specification: Luhn over the NPI's first nine
 * digits prefixed with the 80840 issuer identifier.
 */
export function isValidNpi(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 10) return false;

  const payload = `80840${digits.slice(0, 9)}`;
  let sum = 0;
  let double = true; // the rightmost payload digit is doubled
  for (let i = payload.length - 1; i >= 0; i--) {
    let d = Number(payload[i]);
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return (10 - (sum % 10)) % 10 === Number(digits[9]);
}

/**
 * ICD-10-CM shape: a letter, two characters, optionally a dot and up to four
 * more — then whatever description follows. Group 1 is the code, group 2 the
 * rest. Shared with createOrderPayload.ts, which used to split rows on a
 * digits-only copy that cut "T36.0X5A" off at "T36.0".
 */
export const ICD10_CODE = /^([A-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?)\s*(.*)$/i;

export function isValidIcd10(code: string): boolean {
  const match = code.trim().match(ICD10_CODE);
  return match !== null && match[2] === "";
}

/** An address the payer could deliver to. Shared with createOrderPayload.ts. */
export const EMAIL_ADDRESS = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;

// The SHARED parser, not a local numeric-only copy. The previous private
// regex here rejected every named-month date — "May 17, 2024" flagged as
// "not a real date" — while the display layer read it fine, so the reviewer
// saw a well-formed date wearing a red flag. findDate handles named months,
// all numeric separators, and unambiguous day-first order in one place.
function parseDateParts(value: string): { year: number; month: number; day: number } | null {
  return findDate(value)?.parts ?? null;
}

export function isRealCalendarDate(p: { year: number; month: number; day: number }): boolean {
  if (p.month < 1 || p.month > 12 || p.day < 1) return false;
  const daysInMonth = new Date(p.year, p.month, 0).getDate();
  return p.day <= daysInMonth;
}

/**
 * Validates one engine's reading of one field.
 *
 * Deliberately narrow: it only rejects values that are IMPOSSIBLE for the
 * field, never merely unusual. Being too strict here would discard correct
 * readings and manufacture conflicts, which is the opposite of the point.
 * Fields with no meaningful constraint (names, addresses, plan names) are
 * never rejected.
 */
export function validateFieldValue(fieldName: string, value: string | boolean | null): ValidationResult {
  // A missing value is a legitimate answer, not an invalid one — most forms
  // leave fields blank.
  if (value === null || value === undefined) return VALID;
  if (typeof value === "boolean") return VALID;

  const text = value.trim();
  if (!text) return VALID;

  // Dynamic diagnosis rows are named by position ("Diagnosis 1"), so they are
  // matched by shape rather than by an exact id.
  //
  // There is no ICD-10 reference table in this system, so this checks the CODE'S
  // FORM and nothing more (isValidIcd10: a letter, two characters, optional
  // decimal part — S91.201A, T36.0X5A, M1A.0, O9A.1). That is enough to catch the
  // failures actually seen — a code duplicated into its own description, a stray
  // fragment, a test name landing in the diagnosis section — and it deliberately
  // does not claim the code EXISTS or that it is billable for these tests.
  // Verifying that needs the icd10_codes table the order system holds.
  if (/^Diagnosis \d+$/.test(fieldName)) {
    const code = text.split(/\s+/)[0];
    return isValidIcd10(code) ? VALID : { valid: false, reason: "doesn't start with an ICD-10 code" };
  }

  // Insurance rows are named by rank ("Primary — Policy #"), so the same.
  if (/— Subscriber DOB$/.test(fieldName)) {
    const parts = parseDateParts(text);
    return parts && isRealCalendarDate(parts) ? VALID : { valid: false, reason: "not a real date" };
  }
  if (/— Policy #$/.test(fieldName)) {
    return text.replace(/[^A-Za-z0-9]/g, "").length >= 4
      ? VALID
      : { valid: false, reason: "too short for a policy number" };
  }

  switch (fieldName) {
    case "venipuncture":
      return /^(y|n|yes|no)$/i.test(text) ? VALID : { valid: false, reason: "not Yes or No" };

    case "requisitionType":
      return requisitionTypeFrom(text) !== null ? VALID : { valid: false, reason: "not Blood, Tox, Infectious Disease or PGx" };

    case "sex":
      return /^(m|f|male|female|other|u|unknown)$/i.test(text)
        ? VALID
        : { valid: false, reason: "not a sex" };

    case "npi":
      return isValidNpi(text) ? VALID : { valid: false, reason: "NPI check digit fails" };

    case "patientEmail":
      return EMAIL_ADDRESS.test(text) ? VALID : { valid: false, reason: "not an email address" };

    case "patientState": {
      const compact = text.toUpperCase().replace(/[^A-Z]/g, "");
      const spelled = text.toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
      if (US_STATE_CODES.has(compact) || US_STATE_NAMES.has(spelled)) return VALID;
      return { valid: false, reason: "not a US state" };
    }

    case "patientZip":
      return /^\d{5}(-\d{4})?$/.test(text.replace(/\s/g, ""))
        ? VALID
        : { valid: false, reason: "not a valid ZIP code" };

    case "patientPhone": {
      const digits = text.replace(/\D/g, "");
      if (digits.length === 10) return VALID;
      if (digits.length === 11 && digits.startsWith("1")) return VALID;
      return { valid: false, reason: `${digits.length} digits — a US phone number has 10` };
    }

    case "dateOfBirth": {
      const found = findDate(text);
      const parts = found?.parts ?? parseDateParts(text);
      if (!parts || !isRealCalendarDate(parts)) return { valid: false, reason: "not a real date" };
      const now = new Date();
      // A two-digit year past this one is last century — "1/5/28" on a
      // patient form is 1928, and createOrderPayload sends it that way.
      if (found?.twoDigitYear && parts.year > now.getFullYear()) parts.year -= 100;
      const age = now.getFullYear() - parts.year;
      if (parts.year > now.getFullYear()) return { valid: false, reason: "date of birth is in the future" };
      if (age > 120) return { valid: false, reason: "implies an age over 120" };
      return VALID;
    }

    case "collectionTime": {
      // A real reading was "2.000" — OCR garbage from a handwritten "2:00 p".
      // The date parser happily turned it into 02:00, so it competed as a
      // legitimate time. It lost that vote, but two such readings would form a
      // majority on a collection time that never existed.
      //
      // These forms print the hour blank and AM/PM as two boxes beside it, so a
      // faithful transcription is "9:00 [x] AM" — a real reading, not garbage,
      // but one the regexes below can't see past the brackets. The ticked box
      // is read first; only the bracket-free result goes to the shape checks
      // that follow. A tick that doesn't settle AM vs PM (both marked, or
      // neither) is reported as exactly that rather than as a shape failure —
      // "not a valid time" would send a reviewer looking for a typo that isn't
      // there.
      const marks = readSelectionMarks(text);
      if (marks.meridiemOptions > 0 && marks.meridiem === null) {
        return {
          valid: false,
          reason:
            marks.tickedMeridiems === 0
              ? "AM/PM box isn't marked"
              : "both AM and PM boxes are marked",
        };
      }
      // "AM/PM" as a literal pair is the form's printed MENU, not an answer —
      // it survives transcription when the circle around one half is too faint
      // to see. It carries no information either way, so it is dropped and the
      // digits stand on their own ("14:00 AM/PM" → "14:00").
      const menuStripped = (marks.meridiemOptions > 0 ? marks.text : text).replace(
        /\b[ap]\.?m?\.?\s*\/\s*[ap]\.?m?\.?\b/gi,
        ""
      );
      const compact = menuStripped.replace(/\s+/g, "").toLowerCase();
      const clock = compact.match(/^(\d{1,2}):(\d{2})(?::\d{2})?(a\.?m?\.?|p\.?m?\.?)?$/);
      if (clock) {
        const hour = Number(clock[1]);
        const minute = Number(clock[2]);
        const meridiem = clock[3];
        if (minute > 59) return { valid: false, reason: "minutes over 59" };
        if (hour > 23) return { valid: false, reason: "not a real time" };
        // A 24-hour hour (0, 13-23) beside a meridiem is NOT impossible —
        // collectors write "14:00" on forms that print AM/PM to be marked.
        // The digits carry their own half of the clock: when the mark agrees
        // (14:00 PM) the value is fine; when it contradicts (14:00 AM) the
        // conflict is the thing the reviewer must see, named as a conflict —
        // "not a real time" sends them hunting a typo that isn't there.
        if (meridiem && (hour === 0 || hour > 12)) {
          const digitsSayPM = hour >= 12;
          const markSaysPM = meridiem.startsWith("p");
          return digitsSayPM === markSaysPM
            ? VALID
            : {
                valid: false,
                reason: `24-hour time "${clock[1]}:${clock[2]}" contradicts the ${markSaysPM ? "PM" : "AM"} mark`,
              };
        }
        return VALID;
      }
      // Military / run-together forms: "0900", "930", "1430".
      if (/^(?:[01]?\d|2[0-3])[0-5]\d(hrs?)?$/.test(compact)) return VALID;
      return { valid: false, reason: "not a valid time" };
    }

    case "collectionDate": {
      const parts = parseDateParts(text);
      if (!parts || !isRealCalendarDate(parts)) return { valid: false, reason: "not a real date" };
      const year = new Date().getFullYear();
      // A collection date far outside the plausible window usually means a
      // misread year (a real run produced "07/28/2008" for a 2026 collection).
      if (parts.year < 1990 || parts.year > year + 1) return { valid: false, reason: "collection date is implausible" };
      return VALID;
    }

    default:
      return VALID;
  }
}
