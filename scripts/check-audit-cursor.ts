// Self-check for the audit-log viewer's parameter guard: malformed from/to/cursor
// are the caller's 400, not a PostgREST 500. The cursor is `${at}|${id}`; its
// split/compose lives inside listAuditLog (needs a database), so only the
// validator half is covered here — the round-trip is tests/api/admin.spec.ts's.
// Run: npx tsx --conditions=react-server scripts/check-audit-cursor.ts

import assert from "node:assert";
import { badDateParams } from "../src/lib/auditLog";

const status = (qs: string) => badDateParams(new URLSearchParams(qs))?.status ?? null;

assert.strictEqual(status(""), null, "no params is fine");
assert.strictEqual(status("from=2026-09-01&to=2026-09-18"), null, "well-formed dates pass");
assert.strictEqual(status("from=2026-09-"), 400, "truncated date");
assert.strictEqual(status("to=2026-9-1"), 400, "unpadded date");
assert.strictEqual(status("from=yesterday"), 400);
assert.strictEqual(status("cursor=not-a-date|abc"), 400, "cursor whose `at` half does not parse");
assert.strictEqual(status("cursor=2026-09-18T12:00:00.000Z|0b7a1c2e-3d4f-4a5b-8c6d-7e8f9a0b1c2d"), null, "at|id cursor passes");
assert.strictEqual(status("cursor=2026-09-18T12:00:00.000Z"), null, "legacy at-only cursor passes");
// The id half is interpolated into a PostgREST filter: anything but a UUID is refused here.
assert.strictEqual(status("cursor=2026-09-18T12:00:00.000Z|zzz),or(facility_id.eq.x"), 400, "cursor id that is not a UUID");
assert.strictEqual(status("userId=not-a-uuid"), 400, "userId must be a UUID");
assert.strictEqual(status("sessionId=0b7a1c2e-3d4f-4a5b-8c6d-7e8f9a0b1c2d"), null, "UUID sessionId passes");

// The 400 body names the offending key.
const res = badDateParams(new URLSearchParams("to=2026-9-1"));
assert.ok(res);
res.json().then((body) => {
  assert.deepStrictEqual(body, { error: "to must be a date like 2026-09-18" });
  console.log("check-audit-cursor: OK");
});
