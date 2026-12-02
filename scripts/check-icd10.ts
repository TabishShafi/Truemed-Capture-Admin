// Self-check for the ICD-10 list: the CMS file parser and the matcher's rules —
// a code wins and brings its description, dotless codes are normalised, a
// description alone matches when unambiguous, a misread code falls back to
// the wording, and gibberish goes to the reviewer.
// Run: npx tsx --conditions=react-server scripts/check-icd10.ts

import assert from "node:assert";
import { parseIcd10File, pickDiagnosis, icd10Item, splitDiagnosis, normalizeIcd10 } from "../src/lib/icd10";

const file = Buffer.from(
  [
    "R509    Fever, unspecified",
    "R508    Other specified fever",
    "J0390   Acute tonsillitis, unspecified",
    "L03116  Cellulitis of left lower limb",
    "L03115  Cellulitis of right lower limb",
    "Z79899  Other long term (current) drug therapy",
    "A00     Cholera",
    "not a code line",
    "R509    duplicate line is ignored",
  ].join("\r\n")
);
const rows = parseIcd10File(file);
assert.strictEqual(rows.length, 7, "one row per code, junk and duplicates dropped");
assert.deepStrictEqual(rows[0], { code: "R50.9", description: "Fever, unspecified" }, "the dot goes after the third character");
assert.strictEqual(rows.find((r) => r.code === "A00")?.description, "Cholera", "three-character codes have no dot");

assert.strictEqual(normalizeIcd10("j0390"), "J03.90");
assert.deepStrictEqual(splitDiagnosis("R50.9 Fever"), { code: "R50.9", text: "Fever" });
assert.deepStrictEqual(splitDiagnosis("cellulitis of left lower limb"), { code: null, text: "cellulitis of left lower limb" });

// The database does the code lookup and the word search (see matchRequisitionDiagnoses);
// what is checked here is the pure choice among the rows it returns.
const items = rows.map(icd10Item);
let r = pickDiagnosis("Cellulitis of left lower limb", items);
assert.strictEqual(r.match?.code, "L03.116", "a description alone matches its code");
r = pickDiagnosis("Cellulitis of lower limb", items);
assert.strictEqual(r.match, null, "left or right? left to the reviewer");
assert.ok(r.candidates.length >= 2);
r = pickDiagnosis("Zqx flurble", items);
assert.strictEqual(r.match, null); assert.deepStrictEqual(r.candidates, []);
assert.deepStrictEqual(splitDiagnosis("L03.199 cellulitis of left lower limb"), { code: "L03.199", text: "cellulitis of left lower limb" }, "a code that does not exist leaves the wording to match on");

console.log("check-icd10: OK");
