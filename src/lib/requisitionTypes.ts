// The requisition types a facility can handle, in one place.
//
// Pure data, no Node built-ins: this is imported by client components, the
// same reason pipelines.ts is written this way.
//
// It existed twice before this: as REQUISITION_TYPE_LABELS in lib/facilities.ts
// (server-only, so the admin UI could not import it) and again as a hand-copied
// array inside FacilitiesPanel.tsx. Two lists of the same closed set, one of
// them invisible to the screen that edits it. The numbers are what the
// laboratory receives as `RequisitionType` (see createOrderPayload.ts), so a
// drift between the two copies would have been a mis-routed order.

export const REQUISITION_TYPE_LABELS: Record<number, string> = {
  2: "Blood",
  3: "Tox",
  4: "Infectious Disease",
  11: "PGx",
};

/** The same set as a list, for rendering pickers in a stable order. */
export const REQUISITION_TYPES: { value: number; label: string }[] = Object.entries(REQUISITION_TYPE_LABELS)
  .map(([value, label]) => ({ value: Number(value), label }))
  .sort((a, b) => a.value - b.value);

/** The set of valid values, for validating what arrives over the wire. */
export const REQUISITION_TYPE_IDS = new Set(REQUISITION_TYPES.map((t) => t.value));

// What a reviewer or the extractor may write for each type, compacted (lowercase, letters and digits only).
const TYPE_WORDS: Record<string, number> = {
  blood: 2,
  tox: 3, toxicology: 3,
  infectiousdisease: 4, infectious: 4, id: 4,
  pgx: 11, pharmacogenomics: 11, pharmacogenetics: 11, pharmacogenomic: 11,
};

/** The type number for the "Requisition Type" field's wording, or null when it names none of them. */
export function requisitionTypeFrom(text: string | null | undefined): number | null {
  return TYPE_WORDS[(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")] ?? null;
}

/** Falls back to the raw number: an unrecognised value must stay visible, not render blank. */
export function requisitionTypeLabel(value: number): string {
  return REQUISITION_TYPE_LABELS[value] ?? String(value);
}
