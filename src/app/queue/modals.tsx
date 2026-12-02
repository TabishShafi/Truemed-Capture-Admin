"use client";

import React, { useId, useRef, useState } from "react";
import { PIPELINE } from "@/lib/pipelines";
import { STAGES } from "@/lib/stages";
import { T, Spinner } from "../theme";
import { useDialog } from "../useDialog";

const title: React.CSSProperties = { fontWeight: 800, fontSize: 16, color: T.navy };
const body: React.CSSProperties = { fontSize: 13, color: T.midGray, lineHeight: 1.5 };
const actions: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" };
const MONO = "var(--font-mono), ui-monospace, monospace";

/* ================================================================
   Confirm modal — replaces window.confirm for destructive actions
================================================================ */
export type ConfirmRequest = {
  title: string;
  body: string;
  confirmLabel: string;
  /** May return a promise: the dialog stays open, showing progress, until it settles. */
  onConfirm: () => void | Promise<void>;
  /**
   * The word the reviewer must type, exactly (case-insensitive), before the
   * confirm button will do anything — reserved for the one action here that
   * destroys a whole queue at once, where a single mis-click has no undo. A
   * Cancel/Confirm pair is enough friction for a single record; it is not
   * enough for all of them.
   */
  typeToConfirm?: string;
};

export const ConfirmModal = ({ req, onClose }: { req: ConfirmRequest; onClose: () => void }) => {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const armed = !busy && (!req.typeToConfirm || typed.trim().toUpperCase() === req.typeToConfirm.toUpperCase());
  // Stays open while the action runs, so a slow delete shows progress instead of a page that looks idle.
  const run = async () => {
    setBusy(true);
    try { await req.onConfirm(); } finally { onClose(); }
  };
  const close = () => { if (!busy) onClose(); };
  const titleId = useId();
  // Focus lands on Cancel, not the destructive button: Enter on a dialog that
  // just appeared under the cursor must not delete anything.
  const { ref: dialogRef, props: dialogProps } = useDialog({ onClose: close, role: "alertdialog", labelledBy: titleId, initialFocusRef: req.typeToConfirm ? inputRef : cancelRef });

  return (
    <div data-tm-modal className="tm-modal-backdrop" onClick={close} style={{ zIndex: 70 }}>
      <div ref={dialogRef} {...dialogProps} className="tm-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
        <div id={titleId} style={title}>{req.title}</div>
        <div style={body}>{req.body}</div>
        {req.typeToConfirm && (
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: T.navy, display: "block", marginBottom: 6 }}>
              Type <span style={{ fontFamily: MONO }}>{req.typeToConfirm}</span> to confirm
            </label>
            <input
              ref={inputRef}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && armed) run(); }}
              disabled={busy}
              placeholder={req.typeToConfirm}
              autoComplete="off"
              spellCheck={false}
              style={{ width: "100%", boxSizing: "border-box", border: "1px solid #CBD5E1", borderRadius: 10, padding: "8px 10px", fontSize: 13, fontFamily: MONO, color: T.navy }}
            />
          </div>
        )}
        <div style={actions}>
          <button ref={req.typeToConfirm ? undefined : cancelRef} className="tm-btn tm-btn-ghost" onClick={close} disabled={busy}>Cancel</button>
          <button className="tm-btn tm-btn-danger" disabled={!armed} onClick={run}>{busy ? <><Spinner size={12} /> Working…</> : req.confirmLabel}</button>
        </div>
      </div>
    </div>
  );
};

/* ================================================================
   Pipeline modal — how verification works
================================================================ */
export const PipelineModal = ({ onClose }: { onClose: () => void }) => {
  const steps = [
    { t: STAGES.uploading.label, d: "Drag-and-drop or file picker. A PDF holding several orders is sorted by patient label first." },
    { t: STAGES.extracting.label, d: "Every field is read into your order, with a note of where on the page each value came from." },
    { t: "Checks", d: "A field passes when its value can be anchored to the page and survives validation. No anchor, or a failed check, flags it for a person — nothing is silently trusted.", key: true },
    { t: "Human review", d: "Reviewers only touch flagged fields — side-by-side with the source image. Every override is stored, append-only." },
    { t: "Approve & send", d: "Approving submits the resolved order to the lab, and the outcome — sent, rejected, blocked — is reported and recorded." },
  ];
  const titleId = useId();
  const { ref: dialogRef, props: dialogProps } = useDialog({ onClose, labelledBy: titleId });
  return (
    <div data-tm-modal className="tm-modal-backdrop" onClick={onClose}>
      <div ref={dialogRef} {...dialogProps} className="tm-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
        <div id={titleId} style={title}>How verification works here</div>
        <div style={body}>{PIPELINE.blurb}</div>
        {steps.map((s, i) => (
          <div key={i} style={{ display: "flex", gap: 14 }}>
            <div style={{ minWidth: 26, height: 26, borderRadius: "50%", background: "key" in s && s.key ? `linear-gradient(135deg, ${T.blue}, ${T.green})` : T.lightGray, color: "key" in s && s.key ? "#fff" : T.navy, fontWeight: 800, fontSize: 12.5, display: "flex", alignItems: "center", justifyContent: "center", marginTop: 1 }}>{i + 1}</div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13.5, color: T.navy }}>{s.t}</div>
              <div style={{ ...body, fontSize: 12.5 }}>{s.d}</div>
            </div>
          </div>
        ))}

        <KeyboardGuide />

        <div style={actions}>
          <button className="tm-btn tm-btn-primary" onClick={onClose}>Got it</button>
        </div>
      </div>
    </div>
  );
};

/**
 * The keyboard contract for the review screen — explained here, once, rather
 * than repeated on every single field. It used to run as a line of small
 * print under every open field; there it competed for width with whatever
 * control sat beside it (in a narrow field-list pane it could squeeze that
 * control down to nothing) and repeated the same four facts dozens of times
 * per requisition. A reviewer who already knows this doesn't need to see it
 * again; one who doesn't finds it here, the same place that already explains
 * everything else about how this screen works — and behind the review
 * screen's own Shortcuts button and "?" key, where it is one keypress away.
 *
 * The rows describe ReviewView's handlers, in the same order the keys are
 * bound there; change both together.
 */
export function KeyboardGuide({ headingId }: { headingId?: string } = {}) {
  const rows: { key: string; does: string }[] = [
    { key: "Enter", does: "Save this field, then the next one still needing you. On the last field it hands focus to Approve — a second Enter sends the order." },
    { key: "Backspace\n←", does: "On the Approve button: go back to the last field." },
    { key: "Tab\nShift+Tab", does: "Save, then the literal next / previous field in order, matched ones included." },
    { key: "↓  J", does: "Save, then the next field still needing you. Once none remain, the literal next field." },
    { key: "↑  K", does: "Save, then the field directly above." },
    { key: "N", does: "The next unresolved field." },
    { key: "M", does: "Mark this field Not on document." },
    { key: ".", does: "The next field read from the same place on the document." },
    { key: "(empty)", does: "Saving with nothing typed marks the field Not on document." },
    { key: "⌥P\nAlt+P", does: "On an ordered test: its panel. Type the panel's name or use the arrows, then Enter to go back to the field." },
    { key: "?", does: "This guide." },
    { key: "Esc", does: "Cancel a correction; then close the open field; then leave the requisition." },
  ];
  return (
    <div style={{ borderTop: "1px solid #E2E8F0", paddingTop: 12, marginTop: 4 }}>
      <div id={headingId} style={{ fontWeight: 700, fontSize: 13.5, color: T.navy, marginBottom: 8 }}>Reviewing with the keyboard</div>
      <div style={{ display: "grid", gridTemplateColumns: "88px 1fr", rowGap: 8, columnGap: 12 }}>
        {rows.map((r) => (
          <div key={r.key} style={{ display: "contents" }}>
            <div
              style={{
                fontFamily: MONO,
                fontSize: 11,
                fontWeight: 700,
                color: T.navy,
                background: T.lightGray,
                border: "1px solid #E2E8F0",
                borderRadius: 8,
                padding: "3px 6px",
                textAlign: "center",
                alignSelf: "start",
                whiteSpace: "pre",
              }}
            >
              {r.key}
            </div>
            <div style={{ ...body, fontSize: 12.5 }}>{r.does}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

