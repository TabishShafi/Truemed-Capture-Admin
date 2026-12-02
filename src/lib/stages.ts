// The words a reviewer sees for what the system is doing to a document.
//
// One module, so a stage cannot be named two ways on two screens — and so no
// vendor name ever reaches a pixel. Which company's model reads a page is an
// implementation detail; what the reviewer needs to know is how far along
// their document is and whether it needs them.
//
// Pure data, no Node built-ins: imported by client components.

export type Stage =
  | "uploading"
  | "scanning"
  | "sorting"
  | "extracting"
  | "digging"
  | "ready"
  | "attention"
  | "failed"
  | "sent";

export interface StageMeta {
  /** Short, on the rail and in chips. */
  label: string;
  /** One plain sentence for a tooltip or the current-status line. */
  hint: string;
  /** True while work is still happening — the only stages that animate. */
  active: boolean;
}

export const STAGES: Record<Stage, StageMeta> = {
  uploading: { label: "Uploading", hint: "Receiving the file.", active: true },
  scanning: { label: "Scanning pages", hint: "Reading every page of the document.", active: true },
  sorting: { label: "Splitting orders", hint: "Finding where each order ends and splitting them apart.", active: true },
  extracting: { label: "Extracting data", hint: "Pulling every field and anchoring it to the page.", active: true },
  digging: { label: "Digging deeper", hint: "A second, closer pass over the document.", active: true },
  ready: { label: "Ready to submit", hint: "Every field was read. Give it a quick check, then approve to submit it to the lab.", active: false },
  attention: { label: "Verify", hint: "Some fields could not be confirmed. Check them before submitting.", active: false },
  failed: { label: "Could not process", hint: "Processing stopped. Retry, or check the file.", active: false },
  sent: { label: "Submitted", hint: "Approved and submitted to the lab.", active: false },
};

/**
 * Elapsed time the way a person reads a clock: "42s", "1m 04s", "12m 05s".
 * Under a second still says "1s" — "0s" reads as "didn't run".
 */
export function fmtDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m === 0 ? `${s}s` : `${m}m ${String(s).padStart(2, "0")}s`;
}
