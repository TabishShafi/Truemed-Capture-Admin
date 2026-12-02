// How one field's state is turned into something to look at.
//
// Extracted from CaptureApp.tsx because the field list and the detail panel are now
// separate components that must agree about every field. Left duplicated in two
// files, the row and the panel would eventually show different chips for the same
// field — which reads as a bug in the extraction rather than in the interface.
//
// describeField() at the bottom is the reason this file is worth having: it
// computes the whole cluster once, so there is exactly one answer per field.
//
// IMPORT RULE: types from @/lib/types, helpers from @/lib/fieldHelpers, schema from
// @/lib/schema — never from @/lib/db. That module re-exports the same names as
// values but pulls in supabase.ts, which imports "server-only", so one auto-import
// from @/lib/db in a client module fails the build.

import { CANONICAL_FIELDS, CANONICAL_TESTS, SINGLE_ENGINE_FIELDS } from "@/lib/schema";
import { currentFieldValue, isFieldResolved } from "@/lib/fieldHelpers";
import { formatDateTimeForDisplay } from "@/lib/dateNormalize";
import { PIPELINE } from "@/lib/pipelines";
import { locatedSource } from "@/lib/fieldHitTest";
import type { FieldType, RequisitionField } from "@/lib/types";
import { T } from "@/app/theme";

// Both lists: the single-engine schema adds patientId, which is not in
// CANONICAL_FIELDS. Without the union its review row would be labelled
// "patientId" — the lookup falls back to the raw id rather than failing, so this
// would have been a cosmetic bug nobody traced.
export const CANONICAL_FIELD_BY_ID = Object.fromEntries(
  [...CANONICAL_FIELDS, ...SINGLE_ENGINE_FIELDS].map((f) => [f.id, f])
);
export const CANONICAL_TEST_BY_ID = Object.fromEntries(CANONICAL_TESTS.map((t) => [t.id, t]));

export const LEVEL_META: Record<string, { chip: string; chipBg: string; chipFg: string }> = {
  // Overridden by PIPELINE.verifiedChip — see levelChip below — because with
  // one reader there is nothing to agree.
  match: { chip: "All agree", chipBg: "#E9F5D8", chipFg: "#4C7A11" },
  // Auto-verified under the majority-wins rule, but deliberately styled
  // differently from unanimous so a reviewer can still see that one engine
  // disagreed — otherwise the disagreement would be invisible.
  majority: { chip: "2 of 3", chipBg: "#FEF3E2", chipFg: "#92600A" },
  mismatch: { chip: "No consensus", chipBg: "#FEF2F2", chipFg: "#B91C1C" },
  engine_error: { chip: "Engine failed", chipBg: "#FEF2F2", chipFg: "#B91C1C" },
  human: { chip: "Edited", chipBg: "#E5F4FE", chipFg: "#0369A1" },
};

/**
 * "Edited" vs "Verified". Accepting a value a person agreed with is not an
 * edit — labelling it one makes a clean sign-off look like a correction, and
 * makes real corrections harder to pick out when auditing what was changed.
 */
export function humanChipLabel(field: RequisitionField): string {
  const latest = field.resolutions[field.resolutions.length - 1];
  if (!latest) return "Edited";
  // Marking a field ABSENT is neither an edit nor a verification — it is a
  // reviewer stating the value is not on the document. It read "Edited" beside a
  // blank row, which describes a correction that was never made and gives no
  // clue whether the blank is a decision or an omission.
  if (latest.resolvedValue === null) return "Not on document";
  const engineValues = [field.engineA.value, field.engineB.value, field.engineC?.value ?? null];
  const agreed = engineValues.some(
    (v) => v !== null && String(v).trim() === String(latest.resolvedValue ?? "").trim()
  );
  return agreed ? "Verified" : "Edited";
}

export function levelFor(field: RequisitionField): keyof typeof LEVEL_META {
  if (field.resolutions.length > 0) return "human";
  return field.autoStatus;
}

/**
 * Fields the reviewer is on the hook for: unresolved AND the consensus failed.
 *
 * A resolved mismatch is done; an unresolved majority/match is the machine's to
 * own, not the human's. Deliberately NARROWER than !isFieldResolved(), which is
 * what gates Approve and drives auto-advance — the two are not interchangeable.
 *
 * Lives here rather than in FieldList because three things now have to agree on
 * it: the "To review" filter, the auto-select on open, and the auto-advance
 * after a save. Advancing to a row the filter is hiding leaves the reviewer with
 * an open editor and no visible row.
 */
export function needsReview(field: RequisitionField): boolean {
  const level = levelFor(field);
  return !isFieldResolved(field) && (level === "mismatch" || level === "engine_error");
}

/**
 * The chip text for a field's status. A green field means "one reader showed
 * its source", and the wording has to say exactly that.
 */
export function levelChip(level: keyof typeof LEVEL_META, located = true): string {
  if (level === "match") {
    // A pass on a row with no citation of its own rests on the validators
    // ALONE — nothing was located. Insurance sub-fields and the diagnosis and
    // test rows are all in that position: the extractor cites the policy or
    // the panel, not each value inside it. Showing "Located" beside them
    // claimed a check that had not happened, right next to a line saying the
    // value couldn't be located, which is how the contradiction surfaced.
    if (!located) return "Validated";
    return PIPELINE.verifiedChip;
  }
  if (level === "mismatch") return "Needs review";
  return LEVEL_META[level].chip;
}

/**
 * Whether this field carries a place on the page, not just a value.
 *
 * Delegates to locatedSource — the SAME function the document viewer uses to
 * decide whether it can draw a highlight. They used to disagree: this checked
 * `field.highlight` while the viewer fell back to `engineB.bbox`, so on a record
 * with a bbox and no highlight the panel printed "couldn't locate this value"
 * while the PDF was visibly highlighting it.
 */
export function isLocated(field: RequisitionField): boolean {
  return locatedSource(field) !== null;
}

/** Colour of the field's value: normal when unanimous, amber on a 2-of-3, red when unresolved. */
export function valueTone(level: string): string {
  if (level === "mismatch" || level === "engine_error") return T.red;
  if (level === "majority") return T.amber;
  return T.navy;
}

export function fmtValue(v: string | boolean | null, fieldType?: FieldType, isTimeField = false): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "checked" : "unchecked";
  // Date and time fields are shown canonically. Engines transcribe what is
  // printed — "2:00p" — and consensus picks a winner among spellings rather
  // than producing one, so the value that reaches the reviewer (and the LIS)
  // is whichever engine happened to win rather than a well-formed time.
  if (fieldType === "date") {
    const formatted = formatDateTimeForDisplay(v, isTimeField);
    if (formatted) return formatted;
  }
  return v;
}

/**
 * fmtValue for a field, without the caller having to know which fields are times.
 *
 * The `isTimeField` argument used to be supplied at the call site as
 * `field.name === "collectionTime"` — business logic sitting in the JSX, which
 * would now have to be repeated in the row and in the panel. One of the two would
 * eventually be updated alone.
 */
export function fmtFieldValue(field: RequisitionField, value?: string | boolean | null): string {
  const v = value === undefined ? currentFieldValue(field) : value;
  return fmtValue(v, field.fieldType, field.name === "collectionTime");
}

/**
 * Strips a leading vendor name from a stored flag reason. Exists for rows
 * extracted before the wording in reductoTrust.ts went vendor-neutral.
 */
/**
 * Vendor names out of ANY reviewer-facing sentence — engine error messages are
 * thrown server-side ("Reducto extract job … failed") and stored verbatim as
 * engineAError, so the exception notice would otherwise print the vendor.
 */
export function neutralizeVendorText(text: string): string {
  return text.replace(/\b(Reducto|LandingAI|Unsiloed|Azure(?: [A-Z][a-z]+)*)\b/g, "the extractor");
}

export function neutralizeFlagReason(reason: string): string {
  return reason
    .replace(/^(?:Reducto|LandingAI|Unsiloed|Azure\S*) read /, "Read as ")
    .replace(/^(?:Reducto|LandingAI|Unsiloed|Azure\S*) (?:couldn't|could not) point /, "Could not point ")
    .replace(/^(?:Reducto|LandingAI|Unsiloed|Azure\S*) cited /, "Cited ")
    .replace(/^(?:Reducto|LandingAI|Unsiloed|Azure\S*) /, "The extractor ");
}

/** Everything the row and the panel both need, computed once. */
export interface FieldView {
  label: string;
  level: keyof typeof LEVEL_META;
  meta: (typeof LEVEL_META)[string];
  value: string | boolean | null;
  display: string;
  located: boolean;
  chipLabel: string;
  tone: string;
  resolved: boolean;
  /** A checkbox row — the value is a tick, not text, so it is edited differently. */
  isCheckbox: boolean;
  /**
   * The extractor's own confidence AS A WORD, where it reported one.
   *
   * Shown BESIDE the chip, never instead of it. The two say different things and
   * conflating them would be the same mistake as calling a single reader's
   * output "verified": "Located" is this system's claim that the value was
   * anchored to the page and survived the validators, while this is the vendor's
   * opinion of its own reading. A reviewer deciding how hard to look needs both,
   * and needs to know which is which.
   *
   * Null where the extractor gave no rating.
   */
  confidenceLabel: string | null;
  /** The extractor's justification for that rating ("direct"). Tooltip only. */
  confidenceReason: string | null;
  /** Why the field was flagged, vendor-neutral, or null when not flagged. */
  flagReason: string | null;
  /**
   * The tooltip explaining that self-rating, built here so the row and the
   * panel show the same sentence. Null when the extractor gave no rating.
   */
  confidenceTooltip: string | null;
}

/**
 * The single description of a field's appearance.
 *
 * Both the list row and the detail panel render from this, so they cannot disagree
 * about the chip, the tone or the confidence. `displayName` overrides the label for
 * dynamic rows, which are numbered by position and have no canonical entry.
 */
export function describeField(
  field: RequisitionField,
  displayName?: string
): FieldView {
  const level = levelFor(field);
  const value = currentFieldValue(field);
  const located = isLocated(field);
  const canonicalLabel =
    CANONICAL_FIELD_BY_ID[field.name]?.label ?? CANONICAL_TEST_BY_ID[field.name]?.name ?? field.name;
  // From the citation, because that is where the extractor puts it — the same
  // object that carries the page and the box, so a row that can be located
  // can also say how sure the extractor was about it.
  const confidenceLabel = field.engineA.citation?.confidenceLabel ?? null;
  const confidenceReason = field.engineA.citation?.confidenceReason ?? null;

  // A passing field with NO value is not validated — nothing was found and
  // nothing was checked. "Validated"/"Located" on a blank row claims a check
  // that never ran, so it gets a neutral gray "Not found" instead. Done here so
  // the row, the compact row and the panel cannot disagree about it.
  const emptyPass = level === "match" && value === null;

  return {
    label: displayName ?? canonicalLabel,
    level,
    meta: emptyPass ? { chip: "Not found", chipBg: "#EEF0F3", chipFg: T.midGray } : LEVEL_META[level],
    value,
    display: fmtFieldValue(field, value),
    located,
    chipLabel: emptyPass
      ? "Not found"
      : level === "human"
        ? humanChipLabel(field)
        : levelChip(level, located),
    tone: valueTone(level),
    resolved: isFieldResolved(field),
    isCheckbox: field.fieldType === "checkbox",
    confidenceLabel,
    confidenceReason,
    flagReason: field.flagReason ? neutralizeFlagReason(field.flagReason) : null,
    confidenceTooltip: confidenceLabel
      ? `The extractor rated its own reading of this value "${confidenceLabel}"` +
        (confidenceReason ? ` (${confidenceReason})` : "") +
        `. This is the extractor's self-assessment, not a check this system performed.`
      : null,
  };
}
