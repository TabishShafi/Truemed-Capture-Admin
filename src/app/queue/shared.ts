import type React from "react";

/**
 * Keyboard activation for a `role="button"` row: Enter and Space both fire,
 * matching a real button, but only when the row ITSELF has focus — a key
 * pressed on a nested Retry or × button bubbles up here too, and must not
 * also open the row.
 */
export const activate = (fn: () => void) => (e: React.KeyboardEvent) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
};
