// Which pages of a requisition the extractor reads — see migration 0046.
// Pure helpers shared by the routes and the UI.

/** The page picker shows 1..6: a requisition longer than that is rare, and page 1-2 carry the order. */
export const SCAN_PAGE_MAX = 6;
export const ALL_SCAN_PAGES: number[] = Array.from({ length: SCAN_PAGE_MAX }, (_, i) => i + 1);

/**
 * A setting from a request body: null/undefined/[] mean "no setting" (null);
 * otherwise a sorted, de-duplicated list of page numbers in 1..SCAN_PAGE_MAX.
 * Returns undefined when the value is not a valid setting at all.
 */
export function normalizeScanPages(value: unknown): number[] | null | undefined {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return undefined;
  if (!value.every((v) => Number.isInteger(v) && v >= 1 && v <= SCAN_PAGE_MAX)) return undefined;
  const pages = [...new Set(value as number[])].sort((a, b) => a - b);
  return pages.length === 0 ? null : pages;
}

/** The user's override, else the facility's default, else every page. */
export function effectiveScanPages(user: number[] | null | undefined, facility: number[] | null | undefined): number[] | null {
  return user ?? facility ?? null;
}

/**
 * The pages actually sent for a requisition of `pageCount` pages: the setting
 * clipped to the document. null when nothing is cut (no setting, or the
 * setting covers the whole document); never empty — a setting that names
 * no existing page falls back to the whole document rather than to nothing.
 */
export function pagesToScan(setting: number[] | null, pageCount: number): number[] | null {
  if (!setting) return null;
  const keep = setting.filter((p) => p <= pageCount);
  if (keep.length === 0 || keep.length === pageCount) return null;
  return keep;
}
