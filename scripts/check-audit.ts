// Self-check: the audit revamp's rules that need no database.
// Run: npx tsx --conditions=react-server scripts/check-audit.ts

import assert from "node:assert";
import { auditStore, type AuditContext } from "../src/lib/auditContext";
import { outcomeOf, recordAccessSync } from "../src/lib/accessLog";
import { cleanProps, isUiEvent } from "../src/lib/auditEvents";

const ctx = (background: boolean): AuditContext => ({
  method: "GET",
  route: "/api/requisitions/[id]",
  startedAt: Date.now(),
  ip: null,
  userAgent: null,
  background,
  actor: null,
  requisitionId: null,
  rows: [],
  stamp: null,
});
const user = { id: "00000000-0000-0000-0000-000000000001", email: "a@example.com" };

async function main() {
  // Inside a request, rows are held for the outcome — not written yet.
  const fg = ctx(false);
  await auditStore.run(fg, async () => {
    await recordAccessSync(user, "view", { requisitionId: "r1" });
    await recordAccessSync(user, "approve", { requisitionId: "r1" });
  });
  assert.deepStrictEqual(fg.rows.map((r) => r.action), ["view", "approve"]);

  // A background request (poll, prefetch) keeps its writes, drops its reads.
  const bg = ctx(true);
  await auditStore.run(bg, async () => {
    await recordAccessSync(user, "view");
    await recordAccessSync(user, "list");
    await recordAccessSync(user, "resolve_field");
  });
  assert.deepStrictEqual(bg.rows.map((r) => r.action), ["resolve_field"]);

  // Status → outcome.
  assert.strictEqual(outcomeOf(200), "success");
  assert.strictEqual(outcomeOf(204), "success");
  assert.strictEqual(outcomeOf(401), "denied");
  assert.strictEqual(outcomeOf(403), "denied");
  assert.strictEqual(outcomeOf(404), "failed");
  assert.strictEqual(outcomeOf(409), "failed");
  assert.strictEqual(outcomeOf(500), "failed");

  // Browser events: known names only; identifiers only — free text is dropped.
  assert.strictEqual(isUiEvent("field.select"), true);
  assert.strictEqual(isUiEvent("steal.data"), false);
  assert.strictEqual(isUiEvent("toString"), false);
  assert.deepStrictEqual(
    cleanProps({
      requisitionId: "0b0e6a1e-8f7c-4a1f-9d3e-2c5b7a9e1f00",
      field: "Diagnosis 2",
      target: "approve",
      via: "keyboard",
      page: 3,
      value: "Jane Doe", // unknown key: dropped
    }),
    { requisitionId: "0b0e6a1e-8f7c-4a1f-9d3e-2c5b7a9e1f00", field: "Diagnosis 2", target: "approve", via: "keyboard", page: 3 }
  );
  assert.deepStrictEqual(cleanProps({ requisitionId: "not-a-uuid", field: "x".repeat(61), target: "O'Brien, Mary <script>" }), {});
  assert.deepStrictEqual(cleanProps({ field: "Primary — Payer" }), { field: "Primary — Payer" });
  console.log("check-audit: OK");
}
void main();
