// Where a field's value sits on the rendered page, and which field a click
// landed on.
//
// These two questions are the same question asked in opposite directions, so
// they are answered by the same code. The viewer DRAWS a highlight by turning a
// field's stored geometry into a percentage rectangle over the page image; a
// click SELECTS a field by asking which of those rectangles contains the point.
// Computing them separately — an inverse transform for the click path — would
// mean the clickable area could drift from the visible one, and the failure
// would be a click that selects a field whose highlight is somewhere else. That
// is worse than no feature: it makes the interface assert the wrong provenance
// for a value.
//
// So there is one function, `fieldRect`, and both paths call it. The hit map is
// literally the set of rectangles being drawn.

import type { PageRenderInfo, RequisitionField } from "./types";

export interface DocPage {
  pageNumber: number;
  width: number;
  height: number;
  unit: string;
}

/** A box over a rendered page, as percentages of the DISPLAYED image. */
export interface PageRect {
  left: number;
  top: number;
  width: number;
  height: number;
  pageNumber: number;
}

export function extractPages(engineBRawResponse: unknown): DocPage[] {
  const raw = engineBRawResponse as { pages?: DocPage[] } | null;
  return raw?.pages ?? [];
}

/**
 * Identity of a box AS DRAWN, to a tenth of a percent — about half a pixel on a
 * typical render.
 *
 * Exact equality is not enough. On a real record, lastName and firstName are
 * cited to polygons differing by 0.0001 inch: the same printed line to any eye,
 * and to every pixel, but two distinct keys. That split matters twice over —
 * their fills would stack into a visibly darker box, and the "1 of N fields
 * here" counter would claim each was the only field on it while a click cycled
 * between the two. Shared by the viewer and the review screen's "." shortcut,
 * so "the same box" means one thing.
 */
export const rectKey = (r: PageRect) =>
  [r.left, r.top, r.width, r.height].map((v) => v.toFixed(1)).join(",");

/**
 * Positions a bounding box over a rendered page, as percentages of the
 * displayed image.
 *
 * Two coordinate systems have to be reconciled. Document Intelligence reports
 * boxes in the page's own units (inches for a PDF, pixels for an image), while
 * the displayed render is a CROPPED window onto the page — faxed scans often sit
 * in one corner of a big sheet, and the render trims the blank margins. Without
 * subtracting the crop offset, every highlight lands too far down and to the
 * right.
 *
 * LandingAI's citations arrive already normalized to 0–1 and are paired with
 * pages declared as 1×1 (see citationHighlight.ts), so the same arithmetic
 * covers both without a special case.
 */
export function highlightRect(
  bbox: unknown,
  pages: DocPage[],
  render: PageRenderInfo | null
): PageRect | null {
  const regions = bbox as Array<{ pageNumber: number; polygon: number[] }> | null | undefined;
  const region = regions?.[0];
  if (!region?.polygon || region.polygon.length < 8) return null;
  const page = pages.find((p) => p.pageNumber === region.pageNumber) ?? pages[0];
  if (!page) return null;

  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i + 1 < region.polygon.length; i += 2) {
    xs.push(region.polygon[i]);
    ys.push(region.polygon[i + 1]);
  }
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);

  // Intersect a box with the visible window and express it as percentages of
  // that window. Clamping is not optional: the renders are cropped to the ink
  // bounds plus a small pad (see pdf.ts), and citation boxes routinely overrun
  // that — a parent block spanning the printed margins is wider than the crop.
  // Unclamped, those rects get negative offsets or >100% extents and the
  // overlay draws OUTSIDE the page image, which reads as "the box is in the
  // wrong place". Every consumer (highlight, source regions, hover, hit-test)
  // goes through here, so this is the one place the clamp lives.
  const clamp = (x0: number, y0: number, x1: number, y1: number, w: number, h: number, pageNumber: number): PageRect | null => {
    const left = Math.max(0, x0);
    const top = Math.max(0, y0);
    const right = Math.min(w, x1);
    const bottom = Math.min(h, y1);
    if (right <= left || bottom <= top) return null; // entirely outside the window
    return {
      left: (left / w) * 100,
      top: (top / h) * 100,
      width: ((right - left) / w) * 100,
      height: ((bottom - top) / h) * 100,
      pageNumber,
    };
  };

  // No render metadata (an image upload) — the displayed picture IS the page.
  if (!render) {
    return clamp(minX, minY, maxX, maxY, page.width, page.height, region.pageNumber);
  }

  // page units -> full-render pixels -> pixels within the cropped image.
  const toX = (v: number) => (v / page.width) * render.fullWidth - render.cropX;
  const toY = (v: number) => (v / page.height) * render.fullHeight - render.cropY;

  return clamp(toX(minX), toY(minY), toX(maxX), toY(maxY), render.cropWidth, render.cropHeight, region.pageNumber);
}

/**
 * The geometry to place this field by, or null.
 *
 * Prefers the resolved highlight: it was located from the WINNING value's
 * position in the OCR text, or cited directly by the extractor. Engine B's own
 * bbox is only as good as its field mapping, so it points at the wrong line
 * exactly when its reading was wrong — and doesn't exist at all when another
 * engine won. It stays as a fallback for requisitions extracted before
 * highlights were stored.
 *
 * A FIELD A HUMAN HAS MARKED ABSENT HAS NO LOCATION, whatever the extractor
 * stored. The highlight was drawn round whatever it misread; once a reviewer has
 * said the value is not on the document, that rectangle points at something that
 * is not this field, and leaving it drawn invites the next person to check the
 * correction against the very text that caused the error. It also leaves a row
 * that reads as empty-but-locatable, which is a contradiction — nothing was
 * located.
 *
 * Only an explicit resolution TO NULL does this. A field that merely came back
 * empty and was never resolved keeps its (absent) highlight state unchanged, and
 * a field corrected to a different VALUE keeps its highlight: the reviewer
 * retyped what the box says, so the box is still the right place to look.
 */
export function locatedSource(field: RequisitionField): unknown {
  if (isResolvedAbsent(field)) return null;
  return field.highlight?.regions ?? field.engineB.bbox ?? null;
}

/**
 * A human has explicitly recorded that this field is not on the document.
 *
 * The LATEST resolution decides, not any of them: a field marked absent and then
 * corrected to a value is not absent, and the reverse is equally true. Matches
 * currentFieldValue(), which reads the same end of the list.
 */
export function isResolvedAbsent(field: RequisitionField): boolean {
  const latest = field.resolutions[field.resolutions.length - 1];
  return latest !== undefined && latest.resolvedValue === null;
}

/**
 * One field's rectangle on the page, computed exactly as the viewer draws it.
 *
 * `renders` is empty for an image upload, where the uploaded picture IS the page
 * and there is no crop to undo.
 */
export function fieldRect(
  field: RequisitionField,
  pages: DocPage[],
  renders: PageRenderInfo[],
  isImage: boolean
): PageRect | null {
  const source = locatedSource(field);
  if (!source) return null;
  const regions = source as Array<{ pageNumber: number }> | null | undefined;
  const pageNumber = regions?.[0]?.pageNumber ?? 1;
  const render = renders.find((r) => r.pageNumber === pageNumber) ?? null;
  return highlightRect(source, pages, isImage ? null : render);
}

export interface HitRegion {
  fieldId: string;
  rect: PageRect;
  /** Un-inflated area, used to rank the tightest region first. */
  area: number;
}

/**
 * Every drawable field rectangle, bucketed by page and ordered tightest-first.
 *
 * Ordering by area is what implements "the smallest region wins": a click inside
 * a table cell that also sits inside a wider line box should select the cell, so
 * the first containment hit in this order is the right answer and no second pass
 * is needed.
 *
 * Two guards, each covering a failure that is otherwise completely silent:
 *
 * PAGE MUST EXIST. highlightRect falls back to `pages[0]` when a region names a
 * page it doesn't know, which computes the rectangle against the WRONG page's
 * dimensions while still reporting the claimed page number. When only drawing,
 * that produces a highlight that never appears. When hit-testing, it would file
 * a page-1 rectangle under page 3 and select the wrong field for a click on page
 * 3 — a wrong answer instead of a missing one. This is reachable: a 0-indexed
 * parse response whose first page carries no groundings is not corrected by the
 * page-shift check in engines/landingai.ts, and because every synthetic page is
 * 1×1 the resulting rectangle looks entirely plausible.
 *
 * NUMBERS MUST BE FINITE. Page geometry is read with unvalidated `Number()`
 * (rawStore.extractPageGeometry), so one missing key yields NaN dimensions and
 * NaN rectangles. Every containment test against NaN is false, so hit-testing
 * would simply stop working with nothing to indicate why. A zero-area rectangle
 * is dropped for the same reason it would otherwise win every tie-break.
 */
export function buildHitMap(
  fields: RequisitionField[],
  pages: DocPage[],
  renders: PageRenderInfo[],
  isImage: boolean
): Map<number, HitRegion[]> {
  const byPage = new Map<number, HitRegion[]>();

  for (const field of fields) {
    // A checkbox row has no card to select — TestRow takes no selection
    // callback — so highlighting one would point at a value the reviewer cannot
    // then act on.
    if (field.fieldType === "checkbox") continue;

    const source = locatedSource(field);
    if (!source) continue;
    const regions = source as Array<{ pageNumber: number }> | null | undefined;
    const claimedPage = regions?.[0]?.pageNumber ?? 1;
    if (!pages.some((p) => p.pageNumber === claimedPage)) continue;

    const rect = fieldRect(field, pages, renders, isImage);
    if (!rect) continue;
    if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)) continue;
    if (rect.width <= 0 || rect.height <= 0) continue;

    const list = byPage.get(rect.pageNumber) ?? [];
    list.push({ fieldId: field.id, rect, area: rect.width * rect.height });
    byPage.set(rect.pageNumber, list);
  }

  for (const list of byPage.values()) list.sort((a, b) => a.area - b.area);
  return byPage;
}

export interface HitOptions {
  /**
   * Smallest clickable size, per axis, in the same percentage units as the
   * rectangles. A text line is one or two percent of page height — around ten
   * CSS pixels — which is not a click target, so anything smaller than this is
   * grown symmetrically to reach it.
   *
   * Expressed as a percentage BY THE CALLER, converted from pixels against the
   * measured element. A fixed percentage would be a different physical size on
   * every document: these crops vary from a third of the sheet to all of it.
   */
  minWidth: number;
  minHeight: number;
  /** How far outside every region a click may still land and be attributed, same units. */
  nearestWithinX: number;
  nearestWithinY: number;
}

function inflated(rect: PageRect, minWidth: number, minHeight: number) {
  // Only ever grows a region to the floor — never scales a big one — so an
  // already-comfortable target keeps its exact drawn bounds and does not start
  // overlapping its neighbours.
  const growX = Math.max(0, (minWidth - rect.width) / 2);
  const growY = Math.max(0, (minHeight - rect.height) / 2);
  return {
    left: rect.left - growX,
    top: rect.top - growY,
    right: rect.left + rect.width + growX,
    bottom: rect.top + rect.height + growY,
  };
}

/**
 * Which fields a click at (x%, y%) on this page could mean, tightest first.
 *
 * Returns every region containing the point rather than just one, because a
 * single region legitimately maps to several fields: every sub-field of one
 * insurance policy shares that policy's citation, so up to seven fields can have
 * byte-identical rectangles that no geometric rule can separate. The caller
 * decides which to select and can cycle through the rest.
 *
 * Falls back to the nearest region within the given tolerance when nothing
 * contains the point. On a real requisition most of the page belongs to no
 * field at all — printed labels, blank space, the menu of tests nobody ticked —
 * so a strict containment test alone makes the feature feel broken rather than
 * precise.
 */
export function hitTest(
  regions: HitRegion[] | undefined,
  xPct: number,
  yPct: number,
  opts: HitOptions
): HitRegion[] {
  if (!regions?.length) return [];

  const containing = regions.filter((r) => {
    const box = inflated(r.rect, opts.minWidth, opts.minHeight);
    return xPct >= box.left && xPct <= box.right && yPct >= box.top && yPct <= box.bottom;
  });
  if (containing.length > 0) return containing;

  // Distance to the nearest edge, measured per axis and normalized by that
  // axis's tolerance. Percentages of width and of height are not comparable —
  // a page is far taller than it is wide in page-relative terms — so an
  // unnormalized euclidean distance would reach much further vertically than
  // intended.
  let best: HitRegion | null = null;
  let bestDistance = Infinity;
  for (const r of regions) {
    const box = inflated(r.rect, opts.minWidth, opts.minHeight);
    const dx = Math.max(box.left - xPct, 0, xPct - box.right) / opts.nearestWithinX;
    const dy = Math.max(box.top - yPct, 0, yPct - box.bottom) / opts.nearestWithinY;
    const distance = Math.hypot(dx, dy);
    if (distance <= 1 && distance < bestDistance) {
      best = r;
      bestDistance = distance;
    }
  }
  return best ? [best] : [];
}
