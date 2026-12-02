"use client";

import { Check } from "lucide-react";
import { ALL_SCAN_PAGES } from "@/lib/scanPages";
import { T } from "./theme";

/** A row of 1..6 toggles: which pages of a requisition the extractor reads. */
export function PagePicker({ value, onToggle, disabled }: { value: number[]; onToggle: (page: number) => void; disabled?: boolean }) {
  return (
    <div style={{ display: "flex", gap: 6 }} role="group" aria-label="Pages to read">
      {ALL_SCAN_PAGES.map((n) => {
        const on = value.includes(n);
        return (
          <button
            key={n}
            type="button"
            aria-pressed={on}
            aria-label={`Page ${n}`}
            title={on ? `Page ${n} is read — click to skip it` : `Page ${n} is skipped — click to read it`}
            disabled={disabled}
            onClick={() => onToggle(n)}
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 3,
              padding: "7px 0",
              borderRadius: 10,
              border: `1.5px solid ${on ? T.blue : "#CBD5E1"}`,
              background: on ? "#E0F2FE" : "#fff",
              color: on ? T.blue : T.midGray,
              fontWeight: 700,
              fontSize: 13,
              fontFamily: "inherit",
              cursor: disabled ? "default" : "pointer",
            }}
          >
            {on && <Check size={11} />}
            {n}
          </button>
        );
      })}
    </div>
  );
}

/** "Pages 1, 3" / "Every page", for captions next to the picker. */
export function describeScanPages(pages: number[] | null): string {
  return pages ? `Page${pages.length > 1 ? "s" : ""} ${pages.join(", ")}` : "Every page";
}
