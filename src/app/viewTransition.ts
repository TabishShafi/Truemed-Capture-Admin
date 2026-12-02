// Animated screen changes: runs a state update inside the browser's View
// Transitions API, so the old screen eases out and the new one eases in
// (the animations themselves are CSS — see MOTION_CSS in theme.tsx).
//
// flushSync makes React commit the update inside the transition's callback, so
// the browser snapshots the new screen rather than the old one twice.
//
// Falls back to a plain update — an instant change, as before — where the API
// is missing (older browsers) or the person has asked for reduced motion.

import { flushSync } from "react-dom";

type WithTransitions = Document & { startViewTransition?: (update: () => void) => unknown };

type Transition = { finished: Promise<unknown> };

/**
 * `soft`: a short crossfade for a change WITHIN a screen (a filter, a page of
 * results, a pane) instead of the full page move — see html[data-vt="soft"]
 * in theme.tsx.
 */
export function withViewTransition(update: () => void, opts: { soft?: boolean } = {}): void {
  const doc = typeof document === "undefined" ? null : (document as WithTransitions);
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (!doc?.startViewTransition || reduced) {
    update();
    return;
  }
  const root = document.documentElement;
  if (opts.soft) root.dataset.vt = "soft";
  else delete root.dataset.vt;
  const t = doc.startViewTransition(() => flushSync(update)) as Transition | undefined;
  void t?.finished.finally(() => {
    if (opts.soft) delete root.dataset.vt;
  });
}
