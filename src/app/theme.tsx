// Brand tokens, the injected stylesheet, and the one spinner.
//
// Extracted from CaptureApp.tsx because all three are used by BOTH the queue and
// the review workspace, and the review workspace now lives in its own modules
// under review/. Left in place, every one of those modules would have to import
// from CaptureApp — which imports them back, and a cycle through a React
// component tree is a build error waiting for the wrong import order.
//
// This file holds only what is genuinely shared. Anything used by one screen
// belongs with that screen.

"use client";

import React, { useEffect } from "react";

// "Clinical Clarity" — see DESIGN.md. Light surfaces, electric-cyan primary,
// emerald secondary, replacing the original dark-navy-fill palette. Every key
// name is unchanged from before this pass: the whole app reads colors through
// `T.xxx`, so this re-theme is a values swap here plus a few places (raw
// rgba() glows, big background FILLS that used to be T.navy) that don't
// derive from these keys and needed their own pass — see CaptureApp.tsx's and
// admin/shared.tsx's sidebar stylesheets for the fill side of that.
export const T = {
  blue: "#0284C7",
  green: "#10B981",
  navy: "#0F172A",
  lightGray: "#F8FAFC",
  midGray: "#64748B",
  amber: "#D97706",
  red: "#DC2626",

  // Semantic status pairs (bg/fg), DESIGN.md's exact 5-state palette (Ready /
  // Needs attention / Processing / Failed / Sent — Sent shares Processing's
  // family, same as before). Mirrored in queue/Worklist.tsx's STATUS_META,
  // which still hardcodes its own copy rather than reading these — same
  // reason as always: promoted here first, not invented, so a value that
  // already renders somewhere doesn't drift from this table.
  successBg: "#F0FDF4",
  successFg: "#15803D",
  warningBg: "#FFFBEB",
  warningFg: "#B45309",
  dangerBg: "#FEF2F2",
  dangerFg: "#B91C1C",
  infoBg: "#F0F9FF",
  infoFg: "#0369A1",
  // Distinct from lightGray — a different existing gray, used for a
  // "this doesn't apply" state (e.g. deactivated) rather than a page background.
  neutralBg: "#F1F5F9",
  neutralFg: "#64748B",

  // Elevation — DESIGN.md's exact box-shadow strings, kept here for the same
  // reason the colors are: one place to hold a value everything else reads,
  // rather than each card re-typing its own shadow.
  shadowCard: "0 1px 3px 0 rgba(15, 23, 42, 0.04), 0 1px 2px -1px rgba(15, 23, 42, 0.02)",
  shadowHover: "0 4px 6px -1px rgba(15, 23, 42, 0.05), 0 2px 4px -2px rgba(15, 23, 42, 0.03)",
  shadowModal: "0 20px 25px -5px rgba(15, 23, 42, 0.08), 0 8px 10px -6px rgba(15, 23, 42, 0.04)",
};

/**
 * The stylesheet injected at the top of the app shell.
 *
 * Everything here is a class, a keyframe, or a state the inline styles cannot
 * express: a hover, an animation, a pseudo-element. Layout does NOT belong here —
 * inline styles beat classes on specificity, so a rule that fights one silently
 * loses. Responsive rules that must win against inline styles are handled by
 * useBreakpoint() instead; the ones that set properties no inline style touches
 * live in globals.css, which /login and /extract also load.
 *
 * Note this string is rendered only by CaptureApp, so nothing in it reaches those
 * two pages.
 */
/**
 * The round "touch" cursor, in the brand blue: a translucent dot with a solid
 * ring and a thin white halo (so it still reads on the dark document viewer).
 * Three sizes — resting, over something clickable, pressed. 32px with the
 * hotspot at the centre, the largest size every browser accepts for a cursor.
 */
function touchCursor(r: number, fill: number, fallback: string): string {
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'>` +
    `<circle cx='16' cy='16' r='${r + 1.6}' fill='none' stroke='white' stroke-opacity='0.9' stroke-width='1.6'/>` +
    `<circle cx='16' cy='16' r='${r}' fill='rgba(2,132,199,${fill})' stroke='${T.blue}' stroke-width='2.2'/>` +
    `</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 16 16, ${fallback}`;
}
const CURSOR_REST = touchCursor(8.5, 0.22, "auto");
const CURSOR_HOVER = touchCursor(11, 0.3, "pointer");
const CURSOR_PRESS = touchCursor(7, 0.5, "pointer");

export const FONT_CSS = `
* { box-sizing: border-box; }
.tm-root { font-family: var(--font-sans), 'Plus Jakarta Sans', -apple-system, 'Segoe UI', sans-serif; color: ${T.navy}; }
button { font-family: inherit; }

/* Clickable rows and cards.
   A hover tint used to be the ONLY signal that these are clickable, which is a
   signal that does not exist on a touch screen. The hover stays for a mouse,
   gated so it cannot apply on a device that has no pointer to hover with, and an
   :active state carries the same meaning under a finger. */
.tm-row, .fieldcard { transition: box-shadow 150ms ease, border-color 150ms ease, background 150ms ease; }
@media (hover: hover) {
  .tm-row:hover { background: #F0F9FF; }
  .fieldcard:hover { box-shadow: 0 2px 8px rgba(15,23,42,.08); }
}
.tm-row:active { background: #E0F2FE; }

/* Content that only makes sense with a keyboard — a shortcut hint, an
   instruction to ctrl+scroll. Hidden until the first keydown proves one is in
   use (ReviewView sets data-kbd on <html>), rather than keyed on hover: a
   touchscreen laptop can hover and still has no keyboard in hand, and a
   hover-gated hint was invisible on every device where it mattered. */
.tm-hover-only { display: none; }
/* The keyboard hint in the review header is the first thing to go when the row is
   tight: the Shortcuts button beside it says the same thing, and losing it must
   never cost the Approve button its place on the first line. */
@media (max-width: 1600px) { .tm-kbd-hint { display: none !important; } }
[data-kbd] .tm-hover-only { display: inline; }
.fieldcard:active { box-shadow: 0 1px 4px rgba(25,31,43,.14); }

/* Read by screen readers, invisible to everyone else — the review screen's
   selection announcement. */
.tm-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

/* The box under an open field row (FieldList) wraps whatever the detail panel
   renders. The panel is passed in as an element, which is always truthy, so the
   list cannot tell that it rendered nothing — it draws the box regardless. The
   DOM can: a panel with nothing to say leaves the box with no children. */
[data-detail]:empty { display: none; }

/* Three weights over the page, and they have to stay distinguishable at a
   glance because they answer three different questions:
     .docSource  every place a value was read from  — "what did the extractor use?"
     .docHover   the region under the cursor        — "what would a click select?"
     .docHL      the selected field                 — "which one am I on?"
   All three sit on a white scan, so none of them may be light-on-light. */
/* Weight and shape only — the hue is per-section and set inline. */
.docHL { outline: 3px solid; outline-offset: 2px; border-radius: 3px; }
.docSource { outline: 1px solid; border-radius: 2px; }
.docHover { outline: 2px dashed ${T.navy}; outline-offset: 2px; border-radius: 3px; }

.dropzone { transition: border-color 150ms ease, background 150ms ease; }
.dropzone.drag { border-color: ${T.blue} !important; background: #E0F2FE !important; }
@keyframes slideup { from { opacity:0; translate: 0 8px; } to { opacity:1; translate: 0 0; } }
@keyframes shimmer { 0% { background-position: -420px 0; } 100% { background-position: 420px 0; } }
@keyframes spin { to { transform: rotate(360deg); } }
.tm-skeleton { background: linear-gradient(90deg, #F1F5F9 25%, #F8FAFC 50%, #F1F5F9 75%); background-size: 420px 100%; animation: shimmer 1.15s linear infinite; border-radius: 5px; }
.tm-spinner { border: 2px solid rgba(2,132,199,.25); border-top-color: ${T.blue}; border-radius: 50%; animation: spin .7s linear infinite; }
.toast { animation: slideup .25s ease; }

/* Respect a reader who has asked for less motion. The shimmer and the spinner
   are the two things here that move continuously. */
@media (prefers-reduced-motion: reduce) {
  .tm-skeleton, .tm-spinner, .toast { animation: none; }
  .tm-row, .fieldcard { transition: none; }
}

/* ---- Buttons ------------------------------------------------------------ */
.tm-btn {
  appearance: none; -webkit-appearance: none; border: 1px solid transparent; background: transparent;
  font-family: inherit; font-weight: 700; font-size: 12.5px; line-height: 1.2; color: ${T.navy};
  border-radius: 12px; padding: 7px 14px; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  cursor: pointer; text-decoration: none; white-space: nowrap; position: relative; overflow: hidden;
  transition: transform 150ms ease, box-shadow 150ms ease, background 150ms ease, opacity 150ms ease, border-color 150ms ease, color 150ms ease;
}
.tm-btn:focus-visible { outline: 2px solid ${T.blue}; outline-offset: 2px; }
.tm-add-row:focus-visible { outline: none; border: 2px solid ${T.blue} !important; }
/* Filled buttons use infoFg rather than T.blue: white on #0284C7 is 3.7:1,
   short of AA for 12.5px bold text; #0369A1 clears 5:1. */
.tm-btn-primary { background: ${T.infoFg}; color: #fff; border-color: ${T.infoFg}; }
.tm-btn-ghost { background: transparent; color: ${T.navy}; border-color: #CBD5E1; }
/* Admin → Users: the Facility cell, which opens the user's facility list. */
.tm-facility-chip { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; min-width: 0; justify-self: start; padding: 5px 9px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: ${T.navy}; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.tm-facility-chip:hover:not([disabled]), .tm-facility-chip:focus-visible { border-color: #CBD5E1; background: #fff; }
.tm-facility-chip[disabled] { cursor: default; opacity: .6; }
.tm-facility-chip-more { flex-shrink: 0; padding: 1px 6px; border-radius: 999px; background: #E0E7FF; color: #3730A3; font-size: 11px; font-weight: 700; }
.tm-facility-chip-edit { flex-shrink: 0; opacity: 0; color: ${T.midGray}; }
.tm-facility-chip:hover .tm-facility-chip-edit, .tm-facility-chip:focus-visible .tm-facility-chip-edit { opacity: 1; }
@media (hover: none) { .tm-facility-chip-edit { opacity: 1; } }
.tm-btn-danger { background: #fff; color: ${T.red}; border-color: ${T.red}; }
.tm-btn-hero { background: ${T.infoFg}; color: #fff; border-color: ${T.infoFg}; padding: 10px 18px; font-size: 13.5px; }
.tm-btn-hero::after {
  content: ""; position: absolute; top: 0; bottom: 0; left: -60%; width: 40%; pointer-events: none;
  background: linear-gradient(105deg, rgba(255,255,255,0) 0%, rgba(255,255,255,.45) 50%, rgba(255,255,255,0) 100%);
  transform: translateX(-100%);
}
@media (hover: hover) {
  .tm-btn-primary:hover:not([disabled]), .tm-btn-hero:hover:not([disabled]) { transform: translateY(-1px); box-shadow: 0 6px 18px rgba(2,132,199,.35); }
  .tm-btn-ghost:hover:not([disabled]) { border-color: ${T.navy}; }
  .tm-btn-danger:hover:not([disabled]) { background: ${T.red}; color: #fff; box-shadow: 0 6px 18px rgba(220,38,38,.35); }
  .tm-btn-hero:hover:not([disabled])::after { animation: tm-sheen 600ms ease forwards; }
}
.tm-btn:active:not([disabled]) { transform: translateY(0); box-shadow: none; }
.tm-btn[disabled] { opacity: .55; cursor: default; transform: none; box-shadow: none; }
@keyframes tm-sheen { to { transform: translateX(450%); } }

/* ---- Text inputs -------------------------------------------------------- */
/* One ring, not two: the border IS the focus indicator (plus a soft halo), so
   the browser's default outline is dropped rather than stacked on top of it. */
.tm-input {
  appearance: none; -webkit-appearance: none;
  border: 1.5px solid #CBD5E1; background: #fff; color: ${T.navy}; color-scheme: light;
  border-radius: 12px; padding: 9px 12px; font-size: 13.5px; font-family: inherit; line-height: 1.3;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.tm-input::placeholder { color: ${T.midGray}; }
/* The inline value editor is styled to match a value (14px, bold), and a
   placeholder inherits that — so an empty field's hint read as a value someone
   had written. Smaller and lighter so it can only be taken as a hint — but no
   lighter than midGray, which is the floor for 4.5:1 on white. */
.tm-value-input { font-size: 14px; }
.tm-value-input::placeholder { font-size: 12px; font-weight: 500; color: ${T.midGray}; opacity: 1; }
.tm-input:focus { outline: none; border-color: ${T.blue}; box-shadow: 0 0 0 3px rgba(2,132,199,.16); }
/* iOS zooms the page into any input under 16px on focus, and there is no way
   back out of that zoom that the reviewer asked for. Sizes live in the classes
   above (never inline) precisely so this rule can win. */
@media (pointer: coarse) { .tm-input, .tm-value-input { font-size: 16px; } }

/* ---- Motion: "working" ------------------------------------------------- */
@keyframes tm-scan { from { left: -2px; } to { left: 100%; } }
.tm-scan {
  position: absolute; top: 0; bottom: 0; left: -2px; width: 2px; pointer-events: none;
  background: ${T.blue}; box-shadow: 0 0 8px 2px rgba(2,132,199,.6), 0 0 18px 4px rgba(2,132,199,.25);
  animation: tm-scan 1.6s linear infinite;
}
@keyframes tm-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(2,132,199,.45); } 50% { box-shadow: 0 0 0 6px rgba(2,132,199,0); } }
.tm-pulse { animation: tm-pulse 1.4s ease-in-out infinite; }

/* Progress rail */
.tm-rail-node { width: 10px; height: 10px; border-radius: 50%; background: #CBD5E1; flex-shrink: 0; transition: background 150ms ease; }
.tm-rail-node.done { background: ${T.blue}; }
.tm-rail-node.active { background: ${T.blue}; animation: tm-pulse 1.4s ease-in-out infinite; }
.tm-rail-seg { height: 2px; background: #E2E8F0; flex: 1; transition: background 150ms ease; }
.tm-rail-seg.done { background: ${T.blue}; }

/* Entrance */
/* translate, not transform: an entrance must compose with an element's own
   transform — the toast is centred with translateX(-50%), and a transform
   keyframe overrode it and left the toast off-centre. */
@keyframes tm-rise { from { opacity: 0; translate: 0 6px; } to { opacity: 1; translate: 0 0; } }
.tm-rise { animation: tm-rise 220ms ease-out both; }

/* Modal */
@keyframes tm-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes tm-scale-in { from { opacity: 0; transform: scale(.96); } to { opacity: 1; transform: none; } }
/* The page behind a modal goes soft rather than dark: a light tint and a
   strong blur, fading in. On close, a copy of the modal plays the reverse
   (installModalExits below) — the app itself removes it at once. */
.tm-modal-backdrop { position: fixed; inset: 0; background: rgba(15,23,42,.16); backdrop-filter: blur(14px) saturate(1.1); -webkit-backdrop-filter: blur(14px) saturate(1.1); display: flex; align-items: center; justify-content: center; z-index: 1000; animation: tm-fade 260ms ease-out both; }
@keyframes tm-modal-in { from { opacity: 0; scale: .96; translate: 0 10px; } to { opacity: 1; scale: 1; translate: 0 0; } }
@keyframes tm-modal-out { to { opacity: 0; scale: .97; translate: 0 6px; } }
@keyframes tm-backdrop-out { to { opacity: 0; } }
.tm-modal-backdrop.tm-leaving { animation: tm-backdrop-out 200ms ease-in both; pointer-events: none; }
.tm-modal-backdrop.tm-leaving .tm-modal { animation: tm-modal-out 200ms ease-in both; }
.tm-modal { background: #fff; border-radius: 20px; box-shadow: ${T.shadowModal}; min-width: 240px; max-width: 560px; width: calc(100% - 32px); padding: 22px 24px 20px; animation: tm-modal-in 280ms cubic-bezier(.16, 1, .3, 1) both;
  /* Never taller than the window: a long dialog (How verification works, with its
     keyboard guide) scrolls inside itself. It used to be centred and clipped at
     both ends, which put its title above the screen and its close button below. */
  max-height: calc(100vh - 32px); max-height: calc(100dvh - 32px); overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; }
.tm-modal > * + * { margin-top: 12px; }

@media (prefers-reduced-motion: reduce) {
  .tm-scan, .tm-pulse, .tm-rail-node.active, .tm-btn-hero::after { animation: none; }
  .tm-btn, .tm-rail-node, .tm-rail-seg { transition: none; }
  .tm-btn:hover, .tm-btn:active { transform: none; }
  .tm-rise { animation: tm-fade 220ms ease-out both; }
  .tm-modal { animation: tm-fade 180ms ease both; }
}

/* ---- Scrollbars: a slim floating pill, clear of rounded corners -----------
   Chrome, Edge and Safari draw the custom ::-webkit-scrollbar below — a thin
   pill inset from the edge on a transparent track, which (unlike their
   built-in thin bar) can be kept away from a box's rounded corners: the track
   stops short of them. Firefox has no such pseudo-element and gets its own
   thin bar. Lighter over the dark document viewer. */
::-webkit-scrollbar { width: 12px; height: 12px; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-track { margin: 8px; }
::-webkit-scrollbar-thumb { background: rgba(100, 116, 139, .35); border-radius: 999px; border: 4px solid transparent; background-clip: padding-box; min-height: 36px; }
::-webkit-scrollbar-thumb:hover { background-color: rgba(100, 116, 139, .6); }
.tm-modal::-webkit-scrollbar-track { margin: 20px 0; }
.tm-doc-scroll::-webkit-scrollbar-thumb { background-color: rgba(203, 213, 225, .45); }
.tm-doc-scroll::-webkit-scrollbar-thumb:hover { background-color: rgba(203, 213, 225, .7); }
@supports not selector(::-webkit-scrollbar) {
  * { scrollbar-width: thin; scrollbar-color: rgba(100, 116, 139, .4) transparent; }
  .tm-doc-scroll { scrollbar-color: rgba(203, 213, 225, .5) transparent; }
}

/* ---- Cursor: the round touch cursor (touchCursor above) -------------------
   Mouse and trackpad only; touch screens have no cursor. Text fields keep the
   I-beam and the document viewer keeps its grab hand — those cursors say what
   the pointer will do there. !important beats the inline "cursor: pointer"
   many controls carry. */
@media (pointer: fine) {
  html, body { cursor: ${CURSOR_REST}; }
  a, button, summary, select, label[for], [role="button"], [role="tab"], [role="option"], [role="switch"], [style*="cursor: pointer"], .tm-btn { cursor: ${CURSOR_HOVER} !important; }
  a:active, button:active, summary:active, [role="button"]:active, [role="option"]:active, [style*="cursor: pointer"]:active, .tm-btn:active { cursor: ${CURSOR_PRESS} !important; }
  button:disabled, .tm-btn[disabled], [aria-disabled="true"], [style*="cursor: not-allowed"] { cursor: not-allowed !important; }
  input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="file"]), textarea, [contenteditable="true"] { cursor: text !important; }
}

/* ---- Screen changes (lib: app/viewTransition.ts) --------------------------
   The old screen slides down a little, blurs and fades; the new one comes in
   from blurred to sharp, easing in from the right. The sidebar and the phone
   bars hold still (their own transition names, not animated), and the active
   sidebar tab glides from the old tab to the new one. */
html { background: ${T.lightGray}; }
@keyframes tm-page-out { to { opacity: 0; transform: translateY(14px); filter: blur(6px); } }
@keyframes tm-page-in { from { opacity: 0; transform: translateX(18px) scale(1.008); filter: blur(8px); } }
::view-transition-old(root) { animation: tm-page-out 240ms cubic-bezier(.4, 0, 1, 1) both; }
::view-transition-new(root) { animation: tm-page-in 420ms cubic-bezier(.16, 1, .3, 1) 140ms both; }
.tm-sidebar-shell { view-transition-name: tm-sidebar; }
.tm-phone-top { view-transition-name: tm-phone-top; }
.tm-phone-tabs { view-transition-name: tm-phone-tabs; }
::view-transition-old(tm-sidebar), ::view-transition-old(tm-phone-top), ::view-transition-old(tm-phone-tabs) { display: none; }
::view-transition-group(tm-sidebar), ::view-transition-new(tm-sidebar),
::view-transition-group(tm-phone-top), ::view-transition-new(tm-phone-top),
::view-transition-group(tm-phone-tabs), ::view-transition-new(tm-phone-tabs) { animation: none; }
.tm-side-link[aria-current="page"], .tm-sidebar-link[aria-current="page"] { view-transition-name: tm-active-tab; }
::view-transition-group(tm-active-tab) { animation-duration: 420ms; animation-timing-function: cubic-bezier(.16, 1, .3, 1); }

/* Rows of a list rise one after another rather than all at once — the first
   twelve, 30ms apart; anything further down is off screen anyway. */
.tm-stagger > :nth-child(1) { --tm-i: 1; } .tm-stagger > :nth-child(2) { --tm-i: 2; } .tm-stagger > :nth-child(3) { --tm-i: 3; }
.tm-stagger > :nth-child(4) { --tm-i: 4; } .tm-stagger > :nth-child(5) { --tm-i: 5; } .tm-stagger > :nth-child(6) { --tm-i: 6; }
.tm-stagger > :nth-child(7) { --tm-i: 7; } .tm-stagger > :nth-child(8) { --tm-i: 8; } .tm-stagger > :nth-child(9) { --tm-i: 9; }
.tm-stagger > :nth-child(10) { --tm-i: 10; } .tm-stagger > :nth-child(11) { --tm-i: 11; } .tm-stagger > :nth-child(n + 12) { --tm-i: 12; }
.tm-stagger .tm-rise { animation-delay: calc(var(--tm-i, 0) * 30ms); }

/* ---- Small changes: easy on the eye -------------------------------------
   Anything that appears on its own — banners, errors, notes, popovers, the
   suggestion list, the box under an open field, an opened <details> — fades
   and rises a few pixels instead of popping. Hooked on roles the markup
   already carries (alert / status / listbox) plus .tm-appear for the rest. */
@keyframes tm-appear { from { opacity: 0; translate: 0 4px; } to { opacity: 1; translate: 0 0; } }
.tm-appear, [role="alert"], [role="status"], [role="listbox"], [data-detail], details[open] > :not(summary) { animation: tm-appear 200ms cubic-bezier(.2, .8, .2, 1) both; }

/* Colour, border and shadow changes ease instead of flipping — every button,
   pill, tab and toggle, selected or hovered. Classes with their own
   transition (.tm-btn, .tm-side-link…) keep it. */
button, a, [role="button"], [role="tab"], [aria-pressed], .tm-input, .tm-side-count { transition: background-color .18s ease, color .18s ease, border-color .18s ease, box-shadow .18s ease, opacity .18s ease; }

/* The sidebar slides between full width and the icon rail. Labels clip
   while it moves rather than spilling over the page. */
.tm-sidebar-shell { transition: width .28s cubic-bezier(.16, 1, .3, 1); }
.tm-side-label, .tm-side-head { min-width: 0; overflow: hidden; white-space: nowrap; }
.tm-side-label { animation: tm-appear 220ms ease-out both; }
.tm-side-footer-link, .tm-sidebar-link { overflow: hidden; white-space: nowrap; }

/* Document viewer: the highlight glides to the next field on the same page
   and fades in on a new one; the hover outline fades rather than blinking. */
.docHL { animation: tm-appear 220ms ease-out both; transition: left .28s cubic-bezier(.16, 1, .3, 1), top .28s cubic-bezier(.16, 1, .3, 1), width .28s cubic-bezier(.16, 1, .3, 1), height .28s cubic-bezier(.16, 1, .3, 1); }
@keyframes tm-fade-in { from { opacity: 0; } to { opacity: 1; } }
.docHover { animation: tm-fade-in 140ms ease-out both; }

/* A soft swap (withViewTransition(…, { soft: true })) — a filter, a page of
   results, a pane: a short crossfade, not the full page move. */
@keyframes tm-x-out { to { opacity: 0; } }
@keyframes tm-x-in { from { opacity: 0; } }
html[data-vt="soft"]::view-transition-old(root) { animation: tm-x-out 180ms ease both; }
html[data-vt="soft"]::view-transition-new(root) { animation: tm-x-in 220ms ease both; }

/* Popovers (Settings): grow out of the corner they open from, and shrink
   back into it on close. Individual scale/translate properties, so they
   compose with any transform the element has. */
@keyframes tm-pop-in { from { opacity: 0; scale: .94; translate: 0 6px; } to { opacity: 1; scale: 1; translate: 0 0; } }
@keyframes tm-pop-out { to { opacity: 0; scale: .96; translate: 0 4px; } }
.tm-pop-in { transform-origin: bottom left; animation: tm-pop-in 190ms cubic-bezier(.16, 1, .3, 1) both; }
.tm-pop-out { transform-origin: bottom left; animation: tm-pop-out 150ms ease-in both; pointer-events: none; }

/* The sidebar sits above the page. Its transition name (below) makes it a
   stacking context of its own, which trapped the Settings popover inside it
   — the page's rows and sticky headings painted over the popover. */
.tm-sidebar-shell { position: relative; z-index: 30; }

/* Processing tray flag bar (queue/ProcessingTray.tsx FlagProgress): the fill
   and flag are moved frame by frame in script; on a jump the flag leans back
   as it is pulled forward, then wobbles upright from its foot. */
.tm-flag-fill { transition: background-color .3s ease; }
.tm-pane-divider:hover, .tm-pane-divider:active { background: rgba(37, 99, 235, .35); }
@keyframes tm-flag-lean {
  0% { rotate: 0deg; } 18% { rotate: -24deg; } 42% { rotate: 11deg; }
  62% { rotate: -6deg; } 80% { rotate: 3deg; } 100% { rotate: 0deg; }
}
.tm-flag-lean { transform-origin: 1.2px 19px; animation: tm-flag-lean 1.1s cubic-bezier(.3, .7, .4, 1) both; }

/* Content that is being refreshed in place stays on screen, dimmed. */
.tm-refreshing { opacity: .55; transition: opacity .2s ease; pointer-events: none; }
.tm-refreshed { opacity: 1; transition: opacity .2s ease; }

@media (prefers-reduced-motion: reduce) {
  ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; }
  .tm-stagger .tm-rise { animation-delay: 0ms; }
  .tm-appear, [role="alert"], [role="status"], [role="listbox"], [data-detail], details[open] > :not(summary), .tm-side-label, .docHL, .docHover, .tm-pop-in, .tm-pop-out { animation: none; }
  .tm-sidebar-shell, .docHL, .tm-flag-fill { transition: none; }
  .tm-flag-lean { animation: none; }
}
`;

/**
 * The shared stylesheet, for the root layout — so every page has it,
 * the sign-in, two-factor and password pages included (their spinner and
 * input focus styles did nothing without it).
 */
export const ThemeStyles = () => {
  useEffect(() => installModalExits(), []);
  return <style>{FONT_CSS}</style>;
};

/**
 * Exit animations for every modal, in one place. A modal is unmounted by its
 * owner the moment it closes; this watches for a .tm-modal-backdrop leaving
 * the page, puts that same (now inert) element back for 200ms with
 * .tm-leaving — fade the backdrop, settle the box — and then removes it.
 * React has already let go of the node, so nothing else ever touches it.
 * Off for people who have asked for reduced motion.
 */
function installModalExits(): () => void {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return () => {};
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (!(node instanceof HTMLElement) || node.dataset.tmLeaving) continue;
        const backdrop = node.matches(".tm-modal-backdrop") ? node : node.querySelector<HTMLElement>(".tm-modal-backdrop");
        if (!backdrop || backdrop.isConnected) continue;
        backdrop.dataset.tmLeaving = "1";
        // Not a live modal any more: no focus, no clicks, and the keyboard
        // handlers that pause while [data-tm-modal] is open must not see it.
        backdrop.setAttribute("inert", "");
        backdrop.setAttribute("aria-hidden", "true");
        backdrop.removeAttribute("data-tm-modal");
        backdrop.classList.add("tm-leaving");
        document.body.appendChild(backdrop);
        const remove = () => backdrop.remove();
        backdrop.addEventListener("animationend", (e) => { if (e.target === backdrop) remove(); });
        window.setTimeout(remove, 400);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

export const Spinner = ({ size = 16 }: { size?: number }) => (
  <span className="tm-spinner" style={{ width: size, height: size, display: "inline-block", flexShrink: 0 }} />
);

/** The wordmark in the navy header/sidebar. Shared because both CaptureApp and the admin panel use it. */
export const Logo = ({ dark, compact }: { dark?: boolean; compact?: boolean }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
    <div style={{ width: 30, height: 30, borderRadius: 10, background: `linear-gradient(135deg, ${T.blue}, ${T.green})`, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontWeight: 800, fontSize: 15 }}>t</div>
    <div style={{ fontWeight: 800, fontSize: compact ? 15 : 17, lineHeight: 1.05, color: dark ? "#fff" : T.navy }}>
      truemed <span style={{ fontWeight: 400, opacity: 0.85 }}>| Capture</span>
    </div>
  </div>
);

