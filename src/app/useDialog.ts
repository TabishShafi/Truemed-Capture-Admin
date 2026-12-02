"use client";

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The dialog contract every modal here shares, in one place: the ARIA
 * attributes, Escape closes, Tab cycles inside the dialog instead of
 * wandering off into the page behind it, and focus goes back where it was
 * when the dialog closes. Each modal used to hand-roll the first two and
 * skip the last two.
 *
 * Returns `{ ref, props }` — the ref to put on the dialog element and the
 * props to spread on it. Destructure it once at the hook call
 * (`const { ref: dialogRef, props: dialogProps } = useDialog(...)`): reading
 * `.ref` off the object in JSX is what the React compiler's ref rule flags as
 * a ref access during render. `onClose` is read through a ref so a caller can
 * pass an inline arrow without the effect re-running (and re-focusing) on
 * every parent render.
 */
export function useDialog<T extends HTMLElement = HTMLDivElement>({
  onClose,
  initialFocusRef,
  role = "dialog",
  labelledBy,
}: {
  onClose: () => void;
  /** Where focus lands on open; defaults to the first focusable control, else the dialog itself. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  role?: "dialog" | "alertdialog";
  /** id of the dialog's visible title. */
  labelledBy?: string;
}) {
  const ref = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const focusable = () => Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));

    (initialFocusRef?.current ?? focusable()[0] ?? el).focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === el)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previouslyFocused?.focus?.();
    };
  }, [initialFocusRef]);

  return { ref, props: { role, "aria-modal": true as const, "aria-labelledby": labelledBy, tabIndex: -1 } };
}
