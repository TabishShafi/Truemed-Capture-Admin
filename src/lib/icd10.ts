// ICD-10-CM codes: importing CMS's yearly code file, and matching a
// requisition's diagnosis rows against it. Companion to lib/compendium.ts;
// the matches take the same shape (a CompendiumItem of kind "icd10") so the
// review screen's picker and the approve gate treat both alike.
//
// A diagnosis row on a form is one of: a code ("J03.90"), a code with its
// wording ("R50.9 Fever"), or wording alone ("cellulitis of left lower
// limb"). A code that exists wins outright and brings the official
// description; otherwise the wording is matched on descriptions, accepted
// only when high and unambiguous, and everything else goes to the reviewer.

import "server-only";
import { supabase } from "./supabase";
import { compactName, nameSimilarity } from "./listMatch";
import { currentFieldValue } from "./fieldHelpers";
import type { CompendiumItem, Requisition, TestMatch } from "./types";

const ICD10_LABEL = "ICD-10-CM";

/** "R509" → "R50.9"; already-dotted codes pass through. Uppercased. */
export function normalizeIcd10(raw: string): string {
  const s = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (s.includes(".")) return s;
  return s.length > 3 ? `${s.slice(0, 3)}.${s.slice(3)}` : s;
}

/** A code at the start of the row: "R50.9 Fever" → ["R50.9", "Fever"]; "Fever" → [null, "Fever"]. */
const LEADING_CODE = /^\s*([A-Z][0-9][0-9A-Z](?:\.?[0-9A-Z]{1,4})?)\b[\s:,-]*(.*)$/i;
export function splitDiagnosis(value: string): { code: string | null; text: string } {
  const m = value.match(LEADING_CODE);
  if (!m) return { code: null, text: value.trim() };
  return { code: normalizeIcd10(m[1]), text: m[2].trim() };
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** CMS's icd10cm_codes_YYYY.txt: `CODE<spaces>Description` per line, code without its dot. */
export function parseIcd10File(buffer: Buffer): { code: string; description: string }[] {
  const out: { code: string; description: string }[] = [];
  const seen = new Set<string>();
  for (const line of buffer.toString("utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z][0-9][0-9A-Z]{1,5})\s+(.+?)\s*$/);
    if (!m) continue;
    const code = normalizeIcd10(m[1]);
    if (seen.has(code)) continue;
    seen.add(code);
    out.push({ code, description: m[2] });
  }
  return out;
}

function fail(context: string, error: { message: string } | null): never {
  throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

/** Replaces the whole table with the file's codes. */
export async function importIcd10(buffer: Buffer): Promise<{ codes: number }> {
  const rows = parseIcd10File(buffer);
  if (rows.length === 0) throw new Error("No ICD-10 codes found — expected lines like `R509    Fever, unspecified`");
  const admin = supabase();
  const { error: delError } = await admin.from("icd10_codes").delete().neq("code", "");
  if (delError) fail("importIcd10 (clear)", delError);
  for (let at = 0; at < rows.length; at += 2000) {
    const { error } = await admin.from("icd10_codes").insert(rows.slice(at, at + 2000));
    if (error) fail("importIcd10 (insert)", error);
  }
  return { codes: rows.length };
}

export async function icd10Count(): Promise<number> {
  const { count, error } = await supabase().from("icd10_codes").select("code", { count: "exact", head: true });
  if (error) fail("icd10Count", error);
  return count ?? 0;
}

// ---------------------------------------------------------------------------
// Matching — looked up in the database per row, never the whole list in
// memory: fetching and indexing 75,000 rows took 30 s, once per instance per
// hour, on whoever opened first. A code is one indexed read; wording goes
// through Postgres full-text search (migration 0048) and the few rows that
// come back are scored here.
// ---------------------------------------------------------------------------

const FUZZY_ACCEPT = 0.8;
const FUZZY_MARGIN = 0.05;
const CANDIDATES = 6;

export const icd10Item = (r: { code: string; description: string }): CompendiumItem =>
  ({ kind: "icd10", labId: "", labName: ICD10_LABEL, name: r.description, code: r.code });

function tokensOf(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1))];
}

/** Rows whose description has every word of `text`; failing that, any of them. */
async function rowsByWords(text: string, limit: number): Promise<CompendiumItem[]> {
  const tokens = tokensOf(text);
  if (tokens.length === 0) return [];
  for (const op of [" & ", " | "]) {
    const { data, error } = await supabase()
      .from("icd10_codes")
      .select("code, description")
      .textSearch("description", tokens.join(op), { config: "english" })
      .limit(limit);
    if (error) fail("icd10 search", error);
    if (data && data.length > 0) return data.map(icd10Item);
  }
  return [];
}

/** Pure: `candidates` ranked by how well their description reads as `text`. */
function ranked(text: string, candidates: CompendiumItem[]): { item: CompendiumItem; score: number }[] {
  return candidates
    .map((item) => ({ item, score: nameSimilarity(text, item.name) }))
    .filter((s) => s.score >= 0.4)
    .sort((a, b) => b.score - a.score);
}

/** Pure: the best of `candidates` for `text`, accepted only when high and unambiguous. */
export function pickDiagnosis(text: string, candidates: CompendiumItem[]): { match: CompendiumItem | null; candidates: CompendiumItem[] } {
  const scored = ranked(text, candidates);
  const top = scored.slice(0, CANDIDATES).map((s) => s.item);
  const [best, second] = scored;
  if (best && best.score >= FUZZY_ACCEPT && (!second || best.score - second.score >= FUZZY_MARGIN)) {
    return { match: best.item, candidates: top.filter((c) => c !== best.item) };
  }
  return { match: null, candidates: top };
}

/** The picker's search: a code prefix, or words of the description. */
export async function searchIcd10(q: string, limit = 20): Promise<CompendiumItem[]> {
  const key = q.trim().toUpperCase().replace(/\s+/g, "");
  if (/^[A-Z][0-9][A-Z0-9.]*$/.test(key)) {
    const { data, error } = await supabase().from("icd10_codes").select("code, description").ilike("code", `${normalizeIcd10(key)}%`).order("code").limit(limit);
    if (error) fail("icd10 search", error);
    if (data && data.length > 0) return data.map(icd10Item);
  }
  return ranked(q, await rowsByWords(q, 50)).slice(0, limit).map((s) => s.item);
}

/** The "Diagnosis Codes" rows of a requisition, in order. */
export function diagnosisRowsOf(requisition: Pick<Requisition, "fields">): { fieldId: string; value: string | null }[] {
  return requisition.fields
    .filter((f) => f.section === "Diagnosis Codes")
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((f) => { const v = currentFieldValue(f); return { fieldId: f.id, value: typeof v === "string" ? v : null }; });
}

/** Every diagnosis row against the ICD-10 list; null when no list is loaded (feature off). */
export async function matchRequisitionDiagnoses(rows: { fieldId: string; value: string | null }[]): Promise<TestMatch[] | null> {
  if ((await icd10Count()) === 0) return null;
  const present = rows
    .filter((r): r is { fieldId: string; value: string } => typeof r.value === "string" && r.value.trim() !== "")
    .map((r) => ({ ...r, ...splitDiagnosis(r.value) }));
  // Every code on the form in one read; a code that exists wins outright.
  const codes = [...new Set(present.map((r) => r.code).filter((c): c is string => c !== null))];
  const byCode = new Map<string, CompendiumItem>();
  if (codes.length > 0) {
    const { data, error } = await supabase().from("icd10_codes").select("code, description").in("code", codes);
    if (error) fail("icd10 lookup", error);
    for (const r of data ?? []) byCode.set(r.code, icd10Item(r));
  }
  return Promise.all(
    present.map(async (r) => {
      const exact = r.code ? byCode.get(r.code) : undefined;
      if (exact) return { fieldId: r.fieldId, value: r.value, domain: "icd10" as const, match: exact, candidates: [] };
      // No usable code: the wording, or the whole row when it had no separable code.
      const query = r.text || r.value;
      const picked = compactName(query) ? pickDiagnosis(query, await rowsByWords(query, 50)) : { match: null, candidates: [] };
      return { fieldId: r.fieldId, value: r.value, domain: "icd10" as const, ...picked };
    })
  );
}

export { icd10InformationFrom } from "./compendiumPayload";
