// Self-check for the compendium: the .xlsx reader on a file built here from
// scratch, the header-tolerant parser, and the matcher's rules — exact name,
// code suffix, exact code, unambiguous fuzzy, and the ambiguous case that must
// go to the reviewer. Run: npx tsx --conditions=react-server scripts/check-compendium.ts

import assert from "node:assert";
import { deflateRawSync } from "node:zlib";
import { readXlsx } from "../src/lib/xlsx";
import { makeXlsx as xlsx } from "../tests/support/xlsx";
import { parseCompendium, buildIndex, matchValue, testsInformationFrom, withPanel, type CompendiumEntry } from "../src/lib/compendium";

const header = ["PanelName", "PanelCode", "TestName", "TestCode", "Units", "SpecimenType", "PerformingLab", "PanelType_Assignement"];
const file = xlsx([
  { name: "Notes", rows: [["just a note"]] },
  { name: "Blood Compendium", rows: [
    header,
    ["Female Hormone Panel", "FHP", "Estradiol", "488", "", "Serum", "CPL", "PanelToTestAssignement"],
    ["Female Hormone Panel", "FHP", "FSH", "88", "", "Serum", "CPL", "PanelToTestAssignement"],
    ["Male Hormone Panel", "MHP", "Testosterone", "401", "", "Serum", "CPL", "PanelToTestAssignement"],
    ["CPL REFERENCE TEST", "CPL REFERENCE TEST", "ACYLGLYCINES QUANT, URINE-4092", "4092", "", "Urine", "CPL", "PanelToTestAssignement"],
    ["Basic Anemia Panel (KO)", "", "CBC", "CBC", "", "Blood", "KO Lab", "PanelToTestAssignement"],
    ["Basic Anemia Panel (KO)", "", "Ferritin", "68", "ng/mL", "Serum", "KO Lab", "PanelToTestAssignement"],
    ["Wound & Infection", "WND", "Wound Culture", "WC1", "", "Swab", "KO Lab", "PanelToTestAssignement"],
    ["Wound & Infection w/ABX", "WNDA", "Wound Culture", "WC1", "", "Swab", "KO Lab", "PanelToTestAssignement"],
    ["", "", "orphan row without a panel", "X", "", "", "CPL", ""],
  ] },
]);

const sheets = readXlsx(file);
assert.strictEqual(sheets.length, 2, "both sheets read");
assert.deepStrictEqual(sheets[1].rows[0], header, "header row intact");
assert.strictEqual(sheets[1].rows[5][1], "", "empty PanelCode reads as empty");

const { byLab, skipped } = parseCompendium(file);
assert.deepStrictEqual([...byLab.keys()], ["CPL", "KO Lab"], "grouped by performing lab");
assert.strictEqual(byLab.get("CPL")!.length, 4);
assert.strictEqual(skipped, 1, "the orphan row is skipped, not imported");

// One lab's own catalogue: no PerformingLab column, so the file name names the lab.
const noLab = parseCompendium(xlsx([{ name: "Sheet1", rows: [
  ["PanelName", "PanelCode", "TestName", "TestCode", "RequisitionTypeName"],
  ["Chemistry panel", "Chemistry panel", "CMP", "BLD101", "Core Requisition"],
  ["Other test", "Other test", "%A1C", "BLD245", "Core Requisition"],
] }]), "Lab 274");
assert.deepStrictEqual([...noLab.byLab.keys()], ["Lab 274"], "no PerformingLab column: rows filed under the file name");
assert.strictEqual(noLab.byLab.get("Lab 274")!.length, 2);
assert.strictEqual(parseCompendium(file, "ignored").byLab.has("ignored"), false, "a PerformingLab column wins over the file name");

const entries: CompendiumEntry[] = [];
for (const [labName, list] of byLab) for (const e of list) entries.push({ labId: labName === "CPL" ? "cpl" : "ko", labName, ...e });
const index = buildIndex(entries, ["cpl", "ko"]);

let r = matchValue(index, "female hormone panel");
assert.strictEqual(r.match?.kind, "panel"); assert.strictEqual(r.match?.code, "FHP");
r = matchValue(index, "Acylglycines Quant, Urine");
assert.strictEqual(r.match?.kind, "test"); assert.strictEqual(r.match?.code, "4092", "name without the code suffix matches");
r = matchValue(index, "4092");
assert.strictEqual(r.match?.code, "4092", "a bare code matches");
r = matchValue(index, "Ferritin");
assert.strictEqual(r.match?.kind, "test"); assert.strictEqual(r.match?.labName, "KO Lab");
r = matchValue(index, "Basic Anemia Panel");
assert.strictEqual(r.match?.kind, "panel", "fuzzy but unambiguous: accepted"); assert.strictEqual(r.match?.code, null);
r = matchValue(index, "Wound Infection");
assert.strictEqual(r.match?.code, "WND", "punctuation is ignored: an exact match, not the w/ABX variant");
r = matchValue(index, "Hormone Panel");
assert.strictEqual(r.match, null, "a tie between two panels is left to the reviewer");
assert.ok(r.candidates.length >= 2 && r.candidates.every((c) => c.kind === "panel"), "with the panels offered as candidates");
r = matchValue(index, "Something Nobody Offers");
assert.strictEqual(r.match, null); assert.deepStrictEqual(r.candidates, []);

const ti = testsInformationFrom([
  { fieldId: "a", value: "x", match: matchValue(index, "Female Hormone Panel").match, candidates: [] },
  { fieldId: "b", value: "x", match: matchValue(index, "Basic Anemia Panel (KO)").match, candidates: [] },
  { fieldId: "c", value: "x", match: matchValue(index, "CBC").match, candidates: [] },
  { fieldId: "d", value: "x", match: null, candidates: [] },
]);
assert.deepStrictEqual(ti, [
  { Code: "FHP", Name: "Female Hormone Panel" },
  { Code: "CBC", Name: "CBC" },
  { Code: "68", Name: "Ferritin" },
], "panel code; codeless panel expands to its tests; duplicates collapse; unmatched is not sent");

// withPanel: one test listed under a bundle first, then two category panels.
const a1c = (panel: string): CompendiumEntry => ({ labId: "ko", labName: "KO", panelName: panel, panelCode: panel, testName: "Hemoglobin A1c", testCode: "3075", units: null, specimenType: null });
const pIndex = buildIndex([a1c("Lumas Male Health Panel(KO)"), a1c("OTHER TEST (KO)"), a1c("HEMATOLOGY (KO)")], ["ko"]);
const item = matchValue(pIndex, "Hemoglobin A1c").match!;
assert.strictEqual(item.panels?.length, 3, "a test keeps every panel that lists it");
assert.strictEqual(withPanel(item, null).panelCode, "OTHER TEST (KO)", "no hint: a category panel over a wellness bundle");
assert.strictEqual(withPanel(item, "HEMATOLOGY").panelCode, "HEMATOLOGY (KO)", "the form heading, lab suffix allowed");
assert.strictEqual(withPanel(item, "Lumas Male Health Panel(KO)").panelCode, "Lumas Male Health Panel(KO)", "the reviewer's exact pick wins");
assert.strictEqual(withPanel(item, "CHEMISTRY").panelCode, "OTHER TEST (KO)", "a heading the lab lacks falls back to a category");
const u = buildIndex([a1c("Lumas Male Health Panel(KO)"), a1c("OTHER TEST (KO)"), a1c("URINE CHEMISTRY (KO)")], ["ko"]);
assert.strictEqual(withPanel(matchValue(u, "Hemoglobin A1c").match!, "URINE").panelCode, "URINE CHEMISTRY (KO)", "a close heading picks the closest of the test's own panels");

// Zip bomb: three 60 MB entries pass the per-entry cap but not the total —
// both when the directory declares the sizes honestly and when it lies (0).
function bomb(declared: number): Buffer {
  const data = deflateRawSync(Buffer.alloc(60 * 1024 * 1024));
  const parts: Buffer[] = []; const central: Buffer[] = []; let offset = 0;
  for (const name of ["a", "b", "c"].map((x) => Buffer.from(x))) {
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(declared, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    parts.push(local, name, data); central.push(cd, name); offset += 30 + name.length + data.length;
  }
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(3, 10); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, eocd]);
}
assert.throws(() => readXlsx(bomb(60 * 1024 * 1024)), /inflates too large/, "an honest zip bomb is refused before inflating");
assert.throws(() => readXlsx(bomb(0)), /ERR_BUFFER_TOO_LARGE|larger than|too large/i, "a bomb whose directory lies is stopped by the inflate limit");

console.log("check-compendium: OK");
