// Self-check for the in-memory throttle fallback (lib/loginThrottle.ts memHit),
// which must follow the same rules as the SQL function in migration 0059: the
// max-th hit is allowed and locks; a locked key refuses; the lock expires.
// Run: npx tsx --conditions=react-server scripts/check-login-throttle.ts

import assert from "node:assert";
import { memHit } from "../src/lib/loginThrottle";

for (let i = 0; i < 5; i++) assert.strictEqual(memHit("k", 5, 900, 900), false, `hit ${i + 1} is allowed`);
assert.strictEqual(memHit("k", 5, 900, 900), true, "the 6th is refused: the 5th locked it");
assert.strictEqual(memHit("other", 5, 900, 900), false, "another key is untouched");
assert.strictEqual(memHit("cool", 1, 60, 60), false, "cooldown shape: first allowed");
assert.strictEqual(memHit("cool", 1, 60, 60), true, "cooldown shape: second refused");

const realNow = Date.now;
try {
  Date.now = () => realNow() + 14 * 60_000;
  assert.strictEqual(memHit("k", 5, 900, 900), true, "still locked at 14 min");
  Date.now = () => realNow() + 15 * 60_000 + 1;
  assert.strictEqual(memHit("k", 5, 900, 900), false, "unlocked after 15 min");
} finally {
  Date.now = realNow;
}

console.log("check-login-throttle: OK");
