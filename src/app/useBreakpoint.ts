// Which layout the window is wide enough for.
//
// This exists because the UI is written in inline styles, and inline styles beat
// CSS classes on specificity. A media query cannot override
// `gridTemplateColumns: "1.4fr 90px 1.6fr 170px"` or `flex: "0 1 320px"` without
// `!important` on every rule, and a stylesheet full of `!important` is a worse
// thing to maintain than a hook. So the STRUCTURAL decisions — how many columns
// exist, what the track list is, whether a panel is a column or an overlay — are
// made in JavaScript, and CSS is left to do what it is better at: the properties
// no inline style sets (tap-target minimums, touch-action, safe-area insets), which
// live in globals.css and need no specificity fight at all.
//
// Deliberately three named tiers rather than a raw pixel width. A component asking
// "am I on a phone?" stays readable; a component comparing against 768 invites a
// second, slightly different threshold somewhere else.

"use client";

import { useSyncExternalStore } from "react";

/**
 * Where the layout changes, and why each boundary is where it is.
 *
 * The review screen has two layouts (see ReviewView.tsx): side by side — the
 * field list, with the editor and detail inline under the open row, beside the
 * document — and stacked, one at a time behind segmented tabs.
 *
 *   tablet  768 — iPad portrait. Above this the list and the document sit side by
 *                 side; below it neither gets a usable width and the stacked
 *                 layout takes over.
 *   desktop 1400 — above this the list takes its full 640px rail (wider still
 *                 with the reviewer's column setting). Between 768 and 1400 the
 *                 same side-by-side layout runs with the rail narrowed to 380px
 *                 and one column of fields, because the document is the thing
 *                 being read and at 1024 a 640px rail would leave it 384px —
 *                 about 270px of page at the viewer's default 70% zoom.
 *
 *                 The number has moved with the rail every time the rail grew;
 *                 the rule is that the document must keep a readable share.
 */
export const BREAKPOINTS = { tablet: 768, desktop: 1400 } as const;

export type Breakpoint = "phone" | "tablet" | "desktop";

function currentBreakpoint(): Breakpoint {
  if (window.matchMedia(`(min-width: ${BREAKPOINTS.desktop}px)`).matches) return "desktop";
  if (window.matchMedia(`(min-width: ${BREAKPOINTS.tablet}px)`).matches) return "tablet";
  return "phone";
}

/**
 * Subscribes to both boundaries at once.
 *
 * matchMedia rather than a resize listener: the browser fires these only when a
 * boundary is actually crossed, so dragging a window edge across 900px produces
 * one notification instead of one per frame.
 */
function subscribe(onChange: () => void): () => void {
  const queries = [
    window.matchMedia(`(min-width: ${BREAKPOINTS.desktop}px)`),
    window.matchMedia(`(min-width: ${BREAKPOINTS.tablet}px)`),
  ];
  for (const q of queries) q.addEventListener("change", onChange);
  return () => {
    for (const q of queries) q.removeEventListener("change", onChange);
  };
}

/**
 * The server snapshot, and the one thing to know about it.
 *
 * There is no viewport during server rendering, so this has to guess, and it
 * guesses desktop. A phone therefore paints the desktop layout for a single frame
 * before hydration corrects it.
 *
 * That is tolerable only because the things which would be BROKEN rather than
 * merely wide in that frame — the shell height, the header wrapping, horizontal
 * overflow — are handled in globals.css, which is right on the very first paint
 * and needs no JavaScript. What flips here is which columns render, and one frame
 * of a three-column layout on a phone is invisible in practice.
 *
 * Returning "phone" instead would be worse: it would put the desktop through the
 * same flicker, and desktop is where the app is actually used.
 */
const getServerSnapshot = (): Breakpoint => "desktop";

export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(subscribe, currentBreakpoint, getServerSnapshot);
}

/** Convenience for the common "narrower than tablet" test. */
export function useIsPhone(): boolean {
  return useBreakpoint() === "phone";
}

/**
 * Whether this device has a pointer that can hover.
 *
 * Not the same question as "is the screen small". A touchscreen laptop is wide and
 * cannot hover; a narrow desktop window is small and can. Anything that reveals
 * information ONLY on hover needs this, because on a device that answers false that
 * information is unreachable rather than merely inconvenient — and in the document
 * viewer the hover caption carries the only cue that a repeat tap cycles between
 * fields sharing one citation.
 */
export function useCanHover(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const q = window.matchMedia("(hover: hover)");
      q.addEventListener("change", onChange);
      return () => q.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(hover: hover)").matches,
    // Assume a pointer on the server: the desktop case, and the one where being
    // wrong for a frame costs nothing.
    () => true
  );
}
