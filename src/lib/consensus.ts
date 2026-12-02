import type { FieldType } from "./db";
import { normalizeDateTimeValue, normalizeTimeValue } from "./dateNormalize";
import { validateFieldValue } from "./validators";
import { compactName } from "./listMatch";

export function normalizeValue(v: string | boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  return String(v)
    .toLowerCase()
    // Treat "-", ".", "/" between two digits as the same separator (e.g.
    // "5-14-83" vs "5-14.83" are the same date, just different punctuation
    // one engine happened to transcribe) — otherwise a purely cosmetic
    // difference forces an unnecessary human review.
    .replace(/(\d)[.\-/](?=\d)/g, "$1-")
    // Drop a stray whitespace that lands inside an otherwise-continuous
    // digit run (e.g. "480-758- 4900" vs "480-758-4900" — the same phone
    // number, just split across OCR tokens with an extra space).
    .replace(/([\d-])\s+(?=\d)/g, "$1")
    // Strip wrapping punctuation Document Intelligence sometimes includes
    // from surrounding form context (e.g. "(Female)," vs "Female" — the
    // same value, just captured with its parenthetical/trailing comma).
    .replace(/^[\s(]+/, "")
    .replace(/[\s).,]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

// US states get written either way on a form — one engine reads the printed
// "TEXAS", another the handwritten "TX". They're the same answer, and
// comparing them as text turns a genuine agreement into a false conflict.
const US_STATES: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO",
  connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID",
  illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA",
  maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD",
  tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA",
  "west virginia": "WV", wisconsin: "WI", wyoming: "WY", "district of columbia": "DC",
  "puerto rico": "PR",
};

/** Two-letter code for a state written either way; null if it isn't a state. */
function normalizeState(value: string): string | null {
  const cleaned = value.toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
  if (US_STATES[cleaned]) return US_STATES[cleaned];
  const upper = value.toUpperCase().replace(/[^A-Z]/g, "");
  return Object.values(US_STATES).includes(upper) ? upper : null;
}

/**
 * Comparison keys for a whole set of engine readings — two readings agree
 * exactly when their keys are equal. Exported so the UI picks the SAME winner
 * the consensus did; two implementations drifting apart would let a field be
 * auto-verified on one basis and displayed on another.
 *
 * Keys are produced for the set rather than one value at a time because a
 * value that FAILS validation must be barred from matching anything —
 * including an identical invalid reading from another engine. Two engines
 * both misreading a state as "Tt" is not consensus, it's two failures, and
 * auto-verifying on it would be worse than sending it to a person. Making
 * that key unique needs the value's position, hence the array.
 *
 * The value itself is untouched: the reviewer still sees exactly what each
 * engine read. It simply cannot vote.
 */
export function comparisonKeys(
  values: Array<string | boolean | null>,
  fieldType: FieldType | undefined,
  fieldId?: string
): string[] {
  return values.map((value, index) => {
    if (fieldId && typeof value === "string" && value.trim() && !validateFieldValue(fieldId, value).valid) {
      return `__invalid_${index}__`;
    }
    return normalizeForComparison(value, fieldType, values, fieldId);
  });
}

/** Shared normalization so every engine's value is compared on the same footing. */
/**
 * Sex as a value, not as a spelling. One engine transcribes the printed "F",
 * another expands the checkbox it sits next to into "Female" — the same
 * reading, and pretending otherwise sends a settled field to a human for no
 * reason, which is exactly the noise that makes people stop reading flags.
 *
 * Only the unambiguous equivalences are collapsed. Anything unrecognised is
 * left exactly as written so a genuine disagreement still shows as one.
 */
function normalizeSex(value: string): string | null {
  const v = value.toLowerCase().replace(/[^a-z]/g, "");
  if (!v) return null;
  if (["f", "female", "fem"].includes(v)) return "f";
  if (["m", "male"].includes(v)) return "m";
  if (["u", "unk", "unknown"].includes(v)) return "u";
  return null;
}

function normalizeForComparison(
  value: string | boolean | null,
  fieldType: FieldType | undefined,
  all: Array<string | boolean | null>,
  fieldId?: string
): string {
  // Scoped to the state field so a stray "Texas" inside an address line is
  // never silently rewritten.
  if (fieldId === "patientState" && typeof value === "string") {
    const code = normalizeState(value);
    if (code) return code.toLowerCase();
  }

  // Dynamic diagnosis rows carry "<code> <description>". When every reading
  // names the SAME ICD-10 code, they are the same diagnosis by definition —
  // "E11.9 Diabetes" and "E11.9 Diabetes mellitus type 2" differ only in how
  // much of the description each engine transcribed. Comparing the full
  // strings would flag that for review as though the engines disagreed about
  // the diagnosis, which they don't.
  if (fieldId && /^Diagnosis \d+$/.test(fieldId) && typeof value === "string") {
    const codeOf = (v: string | boolean | null) =>
      typeof v === "string" ? v.trim().match(/^([A-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?)\b/i)?.[1] : undefined;
    const own = codeOf(value);
    // Only when EVERY reading carries a code — otherwise a coded reading would
    // be compared against a description-only one on unequal terms.
    if (own && all.every((v) => codeOf(v))) return own.toUpperCase();
  }

  // Dynamic test rows. listMatch already decided these two readings are the
  // SAME test — that is why they share a row — so voting must not then treat
  // "Wound/Infection w/ABX" and "Wound/Infection w/ ABX" as a disagreement.
  // Using a different notion of equality for matching and for voting made the
  // system contradict itself: one space turned unanimous agreement into a
  // three-way split.
  if (fieldId && /^Test \d+$/.test(fieldId) && typeof value === "string") {
    const compact = compactName(value);
    if (compact) return compact;
  }

  if (fieldId === "sex" && typeof value === "string") {
    const code = normalizeSex(value);
    if (code) return code;
  }

  // Free text: compare on letters and digits only.
  //
  // Three engines transcribing the same credential produced "NP - C", "NP-C"
  // and "NP-C" — the same provider, split into no consensus by a space around
  // a hyphen. Punctuation and spacing are how OCR engines differ from each
  // other, not how two real values differ, so they are removed before
  // comparing. Anything genuinely different — "Le Anne" vs "Lee Anne" — still
  // compares as different, because the letters differ.
  //
  // Deliberately last, after every field-specific rule above: a state, a date,
  // a sex or an ICD-10 code has a better notion of equality than this one.
  if ((fieldType === "text" || fieldType === "select") && typeof value === "string") {
    const compacted = compactName(value);
    if (compacted) return compacted;
  }

  // Collection time is the one field where a bare "1106" means 11:06 rather
  // than a number, so it gets a parser the general date path can't safely use.
  if (fieldId === "collectionTime" && typeof value === "string") {
    const time = normalizeTimeValue(value);
    if (time && all.every((v) => typeof v !== "string" || normalizeTimeValue(v) || !String(v).trim())) return time;
  }

  if (fieldType === "date") {
    const parsed = normalizeDateTimeValue(String(value ?? ""));
    // Only trust date parsing when every value parses — otherwise fall back to
    // text so a half-parsed set isn't compared against raw strings.
    if (parsed && all.every((v) => normalizeDateTimeValue(String(v ?? "")))) return parsed;
  }

  // For checkbox fields, "not mentioned" (null) and "explicitly unchecked"
  // (false) mean the same real-world thing.
  const isCheckbox = all.some((v) => typeof v === "boolean");
  return normalizeValue(isCheckbox ? value ?? false : value);
}
