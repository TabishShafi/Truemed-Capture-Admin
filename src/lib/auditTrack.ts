// The browser half of the audit log: UI actions, batched to /api/audit/events.
//
// track() queues an event; the queue is sent every few seconds, and with
// sendBeacon when the page is hidden or closed so the last actions before
// leaving are not lost. Clicks are recorded for any element carrying a
// `data-audit="name"` attribute (installAuditClicks) — named controls only:
// a click's text is never read, because on this screen text is patient data.
//
// Best-effort by design: a failed send is dropped, never retried into a loop
// and never surfaced to the reviewer. The server-side request rows
// (lib/withAudit.ts) are the authoritative record of what changed; these add
// what the person looked at and clicked in between.

import type { UiEvent, UiEventProps } from "./auditEvents";

const ENDPOINT = "/api/audit/events";
const FLUSH_MS = 4000;
const MAX_BATCH = 50;

type Queued = { event: UiEvent; at: string; props?: UiEventProps };
const queue: Queued[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function send(beacon: boolean): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  while (queue.length > 0) {
    const body = JSON.stringify({ events: queue.splice(0, MAX_BATCH) });
    if (beacon && typeof navigator !== "undefined" && navigator.sendBeacon) {
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }));
    } else {
      void fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
  }
}

/** Records one UI action. Safe to call anywhere; a no-op on the server. */
export function track(event: UiEvent, props?: UiEventProps): void {
  if (typeof window === "undefined") return;
  queue.push({ event, at: new Date().toISOString(), props });
  if (queue.length >= MAX_BATCH) send(false);
  else if (!timer) timer = setTimeout(() => send(false), FLUSH_MS);
}

let installed = false;

/**
 * Once per page: records clicks on `[data-audit]` elements, and flushes the
 * queue when the page is hidden or unloaded. Called by each app shell.
 */
export function installAuditClicks(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  document.addEventListener(
    "click",
    (e) => {
      const el = (e.target as Element | null)?.closest?.("[data-audit]");
      const target = el?.getAttribute("data-audit");
      if (!target) return;
      const requisitionId = el?.closest("[data-audit-requisition]")?.getAttribute("data-audit-requisition") ?? undefined;
      track("ui.click", { target, requisitionId });
    },
    true
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") send(true);
  });
  window.addEventListener("pagehide", () => send(true));
}
