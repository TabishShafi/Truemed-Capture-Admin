// Everything the UI needs to describe the extraction engine, in one place —
// most importantly what "verified" MEANS, because hard-coding that per
// component would have put the same wording in five places and let them drift.
//
// Pure data, no Node built-ins: this is imported by client components.

import type { ResolvedSource } from "./types";

export interface EngineDescriptor {
  key: "engineA" | "engineB" | "engineC";
  /** Full name, shown on hover and beside each reading. */
  label: string;
  /** One character for the agreement dots. */
  short: string;
  color: string;
  source: ResolvedSource;
}

export interface PipelineMeta {
  /** Shown in the header, next to the product name. */
  label: string;
  engines: EngineDescriptor[];
  /**
   * The claim a green field is making. The wording is the point: a single
   * reader showed its source, nothing corroborated the value. A reviewer
   * deciding how hard to look at an auto-verified field is entitled to know that.
   */
  verifiedChip: string;
  verifiedTooltip: string;
  /** One line under the queue heading, so the workspace explains itself. */
  blurb: string;
}

// Vendor-neutral wording throughout, deliberately: the vendor behind the
// engine is an implementation detail a reviewer should never see in the UI.
export const PIPELINE: PipelineMeta = {
  label: "TrueMed Capture",
  engines: [
    { key: "engineA", label: "AI", short: "E", color: "#26B3FA", source: "engine_a" },
  ],
  // "Located", not "Verified". There is one reader, so nothing was verified in
  // the sense a multi-engine system means it — the engine pointed at where on
  // the page the value came from and the value is possible for the field.
  // Calling that "verified" would borrow credibility from a check that didn't
  // happen.
  //
  // A row with no citation of its own (an insurance sub-field, a diagnosis row)
  // must not claim this word at all: see levelChip() in fieldPresentation,
  // which shows "Validated" for those instead. The chip has to be true of the
  // field it sits beside, not of the engine in general.
  verifiedChip: "Located",
  verifiedTooltip:
    "The extraction engine pointed to where on the page this value came from, and the value is possible " +
    "for this field. A confident misread with a good citation can still pass this check — that is what " +
    "review is for.",
  blurb:
    "Scan or upload your orders here. We read each one for you — you only check what we flag.",
};
