// Self-check: the Reducto usage report's arithmetic (lib/usage.ts buildUsageReport).
// Run: npx tsx --conditions=react-server scripts/check-usage.ts

import assert from "node:assert";
import { buildUsageReport, type UsageRow } from "../src/lib/usage";

const row = (r: Partial<UsageRow>): UsageRow => ({
  at: "2026-09-10T10:00:00.000Z", kind: "extract", deep: false, credits: 0, pages: 2, jobId: null,
  facilityId: "fac-a", userId: "u1", userEmail: "a@x", uploadId: null, requisitionId: null, ...r,
});

const rows: UsageRow[] = [
  // Upload 1: a 30-credit split, two requisitions (20 + 25), one retried by u2 (12, deep).
  row({ kind: "split", credits: 30, uploadId: "up1", pages: 4 }),
  row({ kind: "extract", credits: 20, uploadId: "up1", requisitionId: "r1" }),
  row({ kind: "extract", credits: 25, uploadId: "up1", requisitionId: "r2" }),
  row({ kind: "retry", credits: 12, deep: true, uploadId: "up1", requisitionId: "r2", userId: "u2", userEmail: "b@x", at: "2026-09-11T09:00:00.000Z" }),
  // Upload 2 (other facility): split that produced nothing — unattributed.
  row({ kind: "split", credits: 8, uploadId: "up2", facilityId: "fac-b", userId: "u3", userEmail: "c@x" }),
  // A call that reported no credits.
  row({ kind: "extract", credits: null, uploadId: "up3", requisitionId: "r3", facilityId: "fac-b", userId: "u3", userEmail: "c@x" }),
];
const rep = buildUsageReport(rows, "2026-09-10", "2026-09-12", new Map([["r1", "PCC-1"], ["r2", "PCC-2"]]));

assert.strictEqual(rep.totals.credits, 95);
assert.strictEqual(rep.totals.split, 38);
assert.strictEqual(rep.totals.extract, 45);
assert.strictEqual(rep.totals.retry, 12);
assert.strictEqual(rep.totals.deep, 12);
assert.strictEqual(rep.totals.unattributed, 8);
assert.strictEqual(rep.totals.unknownCalls, 1);
assert.strictEqual(rep.totals.requisitions, 3);

const r1 = rep.byRequisition.find((r) => r.requisitionId === "r1")!;
const r2 = rep.byRequisition.find((r) => r.requisitionId === "r2")!;
assert.deepStrictEqual([r1.splitShare, r1.extract, r1.retry, r1.total, r1.requisitionNumber], [15, 20, 0, 35, "PCC-1"]);
assert.deepStrictEqual([r2.splitShare, r2.extract, r2.retry, r2.retries, r2.total, r2.deep], [15, 25, 12, 1, 52, true]);

// Facilities and users carry every row, split included.
assert.deepStrictEqual(rep.byFacility.map((f) => [f.facilityId, f.credits, f.requisitions]), [["fac-a", 87, 2], ["fac-b", 8, 1]]);
assert.deepStrictEqual(rep.byUser.map((u) => [u.userId, u.credits, u.uploads, u.retries]), [["u1", 75, 1, 0], ["u2", 12, 0, 1], ["u3", 8, 2, 0]]);

// Pages: every page each call read (rows default to 2 pages). Split 4 + 2, extracts 2 + 2 + 2, retry 2.
assert.deepStrictEqual(
  [rep.totals.pages, rep.totals.splitPages, rep.totals.extractPages, rep.totals.retryPages],
  [14, 6, 6, 2]
);
// Per requisition, leaving out the 2 pages of the split that produced nothing: (14 - 2) / 3.
assert.strictEqual(rep.totals.pagesPerRequisition, 4);
// 95 credits over 14 pages read.
assert.strictEqual(rep.totals.creditsPerPage, 6.79);
// An order's pages are its extraction plus its retries; the split is not in them.
assert.deepStrictEqual([r1.pages, r2.pages], [2, 4]);
assert.deepStrictEqual(rep.byFacility.map((f) => [f.facilityId, f.pages]), [["fac-a", 10], ["fac-b", 4]]);
assert.deepStrictEqual(rep.byUser.map((u) => [u.userId, u.pages]), [["u1", 8], ["u2", 2], ["u3", 4]]);

// Every day of the period, zero days included.
assert.deepStrictEqual(rep.byDay, [{ day: "2026-09-10", credits: 83, pages: 12 }, { day: "2026-09-11", credits: 12, pages: 2 }, { day: "2026-09-12", credits: 0, pages: 0 }]);
console.log("check-usage: OK");
