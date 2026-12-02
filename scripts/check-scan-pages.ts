// lib/scanPages.ts: what a setting means once it meets a real document.
import assert from "node:assert";
import { normalizeScanPages, effectiveScanPages, pagesToScan } from "../src/lib/scanPages";

assert.strictEqual(normalizeScanPages(null), null);
assert.strictEqual(normalizeScanPages([]), null);
assert.deepStrictEqual(normalizeScanPages([3, 1, 1]), [1, 3]);
assert.strictEqual(normalizeScanPages([0]), undefined);
assert.strictEqual(normalizeScanPages([7]), undefined);
assert.strictEqual(normalizeScanPages("1"), undefined);
assert.deepStrictEqual(normalizeScanPages([1, 2, 3, 4, 5, 6]), [1, 2, 3, 4, 5, 6]); // literal, not "every page"

assert.deepStrictEqual(effectiveScanPages([1], [2]), [1]);
assert.deepStrictEqual(effectiveScanPages(null, [2]), [2]);
assert.strictEqual(effectiveScanPages(null, null), null);

assert.strictEqual(pagesToScan(null, 4), null);
assert.deepStrictEqual(pagesToScan([1, 3], 4), [1, 3]);
assert.deepStrictEqual(pagesToScan([1, 3], 2), [1]); // clipped to the document
assert.strictEqual(pagesToScan([1, 2], 2), null); // nothing cut
assert.strictEqual(pagesToScan([3], 2), null); // names no existing page → whole document, never nothing
console.log("check-scan-pages: OK");
