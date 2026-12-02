// The lab compendium: importing the lab's spreadsheet, and matching what a
// requisition orders against it. See migration 0042 for the tables.
//
// Matching is deliberately layered: an exact name (spacing and punctuation
// ignored) or an exact code wins outright; a fuzzy score is accepted only
// when it is high AND unambiguous; anything else is handed to the reviewer
// with the closest candidates. A wrong panel code is a wrong lab order, so
// "unmatched, please pick" beats a confident guess.
//
// The pure parts (buildIndex / matchValue / testsInformationFrom) take an
// in-memory index so scripts/check-compendium.ts can exercise them without a
// database. The database-facing functions wrap them.

import { swrCache, selectAll } from "./swrCache";
import { diagnosisRowsOf, matchRequisitionDiagnoses } from "./icd10";
import type { OrderMatches } from "./createOrderPayload";
import "server-only";
import { supabase } from "./supabase";
import { readXlsx } from "./xlsx";
import { compactName, nameSimilarity } from "./listMatch";

export interface CompendiumEntry {
  labId: string;
  labName: string;
  panelName: string;
  panelCode: string | null;
  testName: string;
  testCode: string;
  units: string | null;
  specimenType: string | null;
}

export type CompendiumApi = "createorder" | "ce";
export interface PerformingLab { id: string; name: string; api: CompendiumApi; entryCount: number }

export type { CompendiumItem, TestMatch } from "./types";
import type { CompendiumItem, TestMatch, Requisition } from "./types";
import { currentFieldValue } from "./fieldHelpers";

/** The rows the matcher takes from a requisition: its "Tests Ordered" section, in order. */
export function testRowsOf(requisition: Pick<Requisition, "fields">): { fieldId: string; value: string | null; panel?: string | null }[] {
  return requisition.fields
    .filter((f) => f.section === "Tests Ordered")
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((f) => { const v = currentFieldValue(f); return { fieldId: f.id, value: typeof v === "string" ? v : null, panel: f.engineA.panel ?? null }; });
}

/**
 * COMPENDIUM_GATE=1 makes an unmatched test or diagnosis BLOCK approval. Off
 * (the default until the lab's API is live), matching still runs and shows
 * on the review screen, matched rows go out with their codes, and unmatched
 * rows go out as they were read — the behaviour before the compendium existed.
 */
export function compendiumGateOn(): boolean {
  return process.env.COMPENDIUM_GATE === "1";
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const REQUIRED = ["panelname", "testname", "testcode"];

/**
 * Rows of every sheet that carries the compendium header, grouped by
 * performing lab. Header matching ignores case and spacing, so "Panel Name"
 * and "PanelName" both work; the lab's own file uses the latter. A file with
 * no PerformingLab column (one lab's own catalogue) files every row under
 * `defaultLab` — the upload's file name.
 */
export function parseCompendium(buffer: Buffer, defaultLab = ""): { byLab: Map<string, Omit<CompendiumEntry, "labId" | "labName">[]>; skipped: number } {
  const byLab = new Map<string, Omit<CompendiumEntry, "labId" | "labName">[]>();
  let skipped = 0;
  for (const sheet of readXlsx(buffer)) {
    const headerAt = sheet.rows.findIndex((r) => {
      const keys = r.map((c) => c.toLowerCase().replace(/[^a-z]/g, ""));
      return REQUIRED.every((k) => keys.includes(k));
    });
    if (headerAt < 0) continue;
    const keys = sheet.rows[headerAt].map((c) => c.toLowerCase().replace(/[^a-z]/g, ""));
    const col = (k: string) => keys.indexOf(k);
    const cell = (row: string[], k: string) => { const i = col(k); return i >= 0 ? (row[i] ?? "").trim() : ""; };
    for (const row of sheet.rows.slice(headerAt + 1)) {
      const lab = cell(row, "performinglab") || defaultLab.trim();
      const panelName = cell(row, "panelname");
      const testName = cell(row, "testname");
      const testCode = cell(row, "testcode");
      if (!lab || !panelName || !testName || !testCode) { if (row.some(Boolean)) skipped++; continue; }
      const list = byLab.get(lab) ?? [];
      list.push({
        panelName,
        panelCode: cell(row, "panelcode") || null,
        testName,
        testCode,
        units: cell(row, "units") || null,
        specimenType: cell(row, "specimentype") || null,
      });
      byLab.set(lab, list);
    }
  }
  return { byLab, skipped };
}

function fail(context: string, error: { message: string } | null): never {
  throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

/**
 * Loads a spreadsheet: each performing lab named in it is created if new, and
 * its rows are REPLACED by the file's — the file is the lab's current
 * catalogue, and a test the lab dropped must stop matching. Labs not named
 * in the file are untouched. Every entry is uniquely keyed by (lab, panel,
 * test); duplicates within a file collapse to one.
 */
export async function importCompendium(buffer: Buffer, defaultLab: string, api: CompendiumApi): Promise<{ labs: { name: string; entries: number }[]; skipped: number }> {
  const { byLab, skipped } = parseCompendium(buffer, defaultLab);
  if (byLab.size === 0) throw new Error("No compendium rows found — the sheet needs PanelName, TestName and TestCode columns");
  const admin = supabase();
  const labs: { name: string; entries: number }[] = [];
  for (const [name, entries] of byLab) {
    const { data: lab, error } = await admin.from("performing_labs").upsert({ name, api }, { onConflict: "name,api" }).select("id").single();
    if (error || !lab) fail("importCompendium (lab)", error);
    const { error: delError } = await admin.from("compendium_entries").delete().eq("lab_id", lab.id);
    if (delError) fail("importCompendium (clear)", delError);
    const seen = new Set<string>();
    const rows = entries
      .filter((e) => { const k = `${compactName(e.panelName)}|${compactName(e.testName)}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .map((e) => ({ lab_id: lab.id, panel_name: e.panelName, panel_code: e.panelCode, test_name: e.testName, test_code: e.testCode, units: e.units, specimen_type: e.specimenType }));
    for (let at = 0; at < rows.length; at += 500) {
      const { error: insError } = await admin.from("compendium_entries").insert(rows.slice(at, at + 500));
      if (insError) fail("importCompendium (insert)", insError);
    }
    labs.push({ name, entries: rows.length });
    invalidateIndex();
  }
  return { labs, skipped };
}

/** Removes a performing lab; its rows and every facility's tick go with it (on delete cascade, 0042). */
export async function deleteLab(id: string): Promise<string | null> {
  const { data, error } = await supabase().from("performing_labs").delete().eq("id", id).select("name");
  if (error) fail("deleteLab", error);
  invalidateIndex();
  return data?.[0]?.name ?? null;
}

export async function listLabs(): Promise<PerformingLab[]> {
  const { data, error } = await supabase().from("performing_labs").select("id, name, api, compendium_entries(count)").order("name");
  if (error) fail("listLabs", error);
  return (data ?? []).map((l) => ({ id: l.id, name: l.name, api: l.api as CompendiumApi, entryCount: (l.compendium_entries as unknown as { count: number }[])[0]?.count ?? 0 }));
}

export async function getFacilityLabIds(facilityId: string): Promise<string[]> {
  const { data, error } = await supabase().from("facility_performing_labs").select("lab_id, priority").eq("facility_id", facilityId).order("priority");
  if (error) fail("getFacilityLabIds", error);
  return (data ?? []).map((r) => r.lab_id as string);
}

/** Replaces the facility's labs; array order is preference order. */
export async function setFacilityLabIds(facilityId: string, labIds: string[]): Promise<void> {
  const admin = supabase();
  const { error } = await admin.from("facility_performing_labs").delete().eq("facility_id", facilityId);
  if (error) fail("setFacilityLabIds (clear)", error);
  if (labIds.length === 0) { invalidateIndex(); return; }
  const { error: insError } = await admin.from("facility_performing_labs").insert(labIds.map((lab_id, priority) => ({ facility_id: facilityId, lab_id, priority })));
  if (insError) fail("setFacilityLabIds (insert)", insError);
  invalidateIndex();
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export interface CompendiumIndex {
  /** Panels then tests, in lab preference order — the order ties are broken in. */
  items: CompendiumItem[];
  /** compactName → items, for the exact pass. */
  byName: Map<string, CompendiumItem[]>;
  /** compactName(code) → items. */
  byCode: Map<string, CompendiumItem[]>;
}

/** The lab's send-out names carry their code as a suffix: "ACYLGLYCINES QUANT, URINE-4092". */
const CODE_SUFFIX = /-([A-Za-z0-9]+)$/;

function push(map: Map<string, CompendiumItem[]>, key: string, item: CompendiumItem) {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(item); else map.set(key, [item]);
}

/** `labOrder` is the facility's preference; entries from labs not listed are ignored. */
export function buildIndex(entries: CompendiumEntry[], labOrder: string[]): CompendiumIndex {
  const rank = new Map(labOrder.map((id, i) => [id, i]));
  const sorted = entries.filter((e) => rank.has(e.labId)).sort((a, b) => rank.get(a.labId)! - rank.get(b.labId)!);
  const panels = new Map<string, CompendiumItem>();
  // One entry per (lab, test): a test listed under several panels — HCT in
  // HEMATOLOGY and in every hormone panel — is still one orderable thing.
  const tests = new Map<string, CompendiumItem>();
  for (const e of sorted) {
    const pk = `${e.labId}|${compactName(e.panelName)}`;
    let panel = panels.get(pk);
    if (!panel) {
      panel = { kind: "panel", labId: e.labId, labName: e.labName, name: e.panelName, code: e.panelCode, tests: [] };
      panels.set(pk, panel);
    }
    if (!panel.tests!.some((t) => t.code === e.testCode)) panel.tests!.push({ code: e.testCode, name: e.testName });
    const tk = `${e.labId}|${compactName(e.testCode)}|${compactName(e.testName)}`;
    const test = tests.get(tk);
    if (!test) tests.set(tk, { kind: "test", labId: e.labId, labName: e.labName, name: e.testName, code: e.testCode, panelName: e.panelName, panelCode: e.panelCode, panels: [{ name: e.panelName, code: e.panelCode }] });
    else if (!test.panels!.some((p) => p.name === e.panelName)) test.panels!.push({ name: e.panelName, code: e.panelCode });
  }
  const items = [...panels.values(), ...tests.values()];
  const byName = new Map<string, CompendiumItem[]>();
  const byCode = new Map<string, CompendiumItem[]>();
  for (const item of items) {
    push(byName, compactName(item.name), item);
    const suffix = CODE_SUFFIX.exec(item.name);
    if (suffix) push(byName, compactName(item.name.slice(0, -suffix[0].length)), item);
    if (item.code) push(byCode, compactName(item.code), item);
  }
  return { items, byName, byCode };
}

/** Fuzzy acceptance: high, and clearly ahead of the runner-up. */
const FUZZY_ACCEPT = 0.8;
const FUZZY_MARGIN = 0.05;
const CANDIDATES = 6;

export function matchValue(index: CompendiumIndex, value: string): { match: CompendiumItem | null; candidates: CompendiumItem[] } {
  const key = compactName(value);
  if (!key) return { match: null, candidates: [] };

  // Exact name (panel before test — the index is ordered so), then exact code.
  const exact = index.byName.get(key) ?? index.byCode.get(key);
  if (exact?.length) return { match: exact[0], candidates: exact.slice(1, CANDIDATES) };

  // Fuzzy, panels and tests alike; the reviewer sees the rest either way.
  const scored = index.items
    .map((item) => ({ item, score: nameSimilarity(value, item.name.replace(CODE_SUFFIX, "")) }))
    .filter((s) => s.score >= 0.4)
    .sort((a, b) => b.score - a.score);
  const candidates = scored.slice(0, CANDIDATES).map((s) => s.item);
  const best = scored[0];
  const second = scored[1];
  if (best && best.score >= FUZZY_ACCEPT && (!second || best.score - second.score >= FUZZY_MARGIN || second.item.name === best.item.name)) {
    return { match: best.item, candidates: candidates.filter((c) => c !== best.item) };
  }
  return { match: null, candidates };
}

export { testsInformationFrom, withPanel } from "./compendiumPayload";
import { withPanel } from "./compendiumPayload";

// One index per facility, briefly. The review screen polls every few seconds
// and the catalogue is thousands of rows; a minute of staleness after an
// upload is invisible next to the upload itself.
// ponytail: per-process cache; fine for one or two instances, revisit if the
// admin's "I just uploaded and nothing changed" complaint ever arrives.
// Served stale past ten minutes and reloaded behind the request (lib/swrCache.ts);
// an upload on this instance drops it at once, so the TTL only bounds how long
// another instance's upload takes to show here.
const indexCache = swrCache<CompendiumIndex | null>(10 * 60_000);
export function invalidateIndex() { indexCache.clear(); }

/** The facility's index, or null when it has no performing labs assigned (feature off). */
export function facilityIndex(facilityId: string): Promise<CompendiumIndex | null> {
  return indexCache.get(facilityId, async () => {
    // Only labs of the API this facility sends to (0057); paused sends nowhere, so nothing matches.
    const [ticked, { data: facility, error }] = await Promise.all([
      getFacilityLabIds(facilityId),
      supabase().from("facilities").select("send_ce, send_createorder").eq("id", facilityId).maybeSingle(),
    ]);
    if (error) fail("facilityIndex (facility)", error);
    const api: CompendiumApi | null = facility?.send_ce ? "ce" : facility?.send_createorder ? "createorder" : null;
    if (!api || ticked.length === 0) return null;
    const { data: ofApi, error: labError } = await supabase().from("performing_labs").select("id").in("id", ticked).eq("api", api);
    if (labError) fail("facilityIndex (labs)", labError);
    const keep = new Set((ofApi ?? []).map((l) => l.id as string));
    const labIds = ticked.filter((id) => keep.has(id));
    if (labIds.length === 0) return null;
    type Row = { lab_id: string; panel_name: string; panel_code: string | null; test_name: string; test_code: string; units: string | null; specimen_type: string | null; lab: { name: string } | { name: string }[] | null };
    // Paged: a lab's catalogue is thousands of rows and one request stops at 1,000.
    const data = await selectAll<Row>(
      (from, to) =>
        supabase()
          .from("compendium_entries")
          .select("lab_id, panel_name, panel_code, test_name, test_code, units, specimen_type, lab:performing_labs(name)")
          .in("lab_id", labIds)
          // The file's order (migration 0047): paging needs a stable key, and a codeless panel's tests go out in it.
          .order("position")
          .range(from, to),
      (error) => fail("facilityIndex", error)
    );
    const entries: CompendiumEntry[] = data.map((r) => {
      const lab = Array.isArray(r.lab) ? r.lab[0] : r.lab;
      return { labId: r.lab_id, labName: lab?.name ?? "", panelName: r.panel_name, panelCode: r.panel_code, testName: r.test_name, testCode: r.test_code, units: r.units, specimenType: r.specimen_type };
    });
    return buildIndex(entries, labIds);
  });
}

/** Every "Tests Ordered" row of a requisition against the facility's compendium; null when the feature is off. */
export async function matchRequisitionTests(
  facilityId: string,
  rows: { fieldId: string; value: string | null; panel?: string | null }[]
): Promise<TestMatch[] | null> {
  const index = await facilityIndex(facilityId);
  if (!index) return null;
  return rows
    .filter((r): r is { fieldId: string; value: string; panel?: string | null } => typeof r.value === "string" && r.value.trim() !== "")
    .map((r) => {
      const { match, candidates } = matchValue(index, r.value);
      return { fieldId: r.fieldId, value: r.value, domain: "tests" as const, match: match && withPanel(match, r.panel), candidates };
    });
}

/** Search for the reviewer's picker: panels and tests of the facility's labs, best first. */
export function searchIndex(index: CompendiumIndex, q: string, limit = 20): CompendiumItem[] {
  const key = compactName(q);
  if (!key) return index.items.filter((i) => i.kind === "panel").slice(0, limit);
  return index.items
    .map((item) => ({ item, score: compactName(item.name).startsWith(key) ? 1 : nameSimilarity(q, item.name.replace(CODE_SUFFIX, "")) }))
    .filter((s) => s.score >= 0.3)
    .sort((a, b) => b.score - a.score || (a.item.kind === "panel" ? -1 : 1))
    .slice(0, limit)
    .map((s) => s.item);
}

/**
 * What the order's tests and diagnoses match, for the payload. null when the
 * lists cannot be read — logged, and the order goes out as written, the way
 * it did before the lists existed (the gate, when on, refuses instead).
 */
export async function orderMatches(requisition: Pick<Requisition, "id" | "facilityId" | "fields">): Promise<OrderMatches | null> {
  try {
    return {
      tests: await matchRequisitionTests(requisition.facilityId, testRowsOf(requisition)),
      diagnoses: await matchRequisitionDiagnoses(diagnosisRowsOf(requisition)),
    };
  } catch (err) {
    console.error(`[approve ${requisition.id}] lab lists unavailable — sending the order as written:`, err);
    return null;
  }
}
