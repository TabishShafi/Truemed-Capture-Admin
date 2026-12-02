// lib/swrCache.ts: one load per key at a time; stale served, refreshed behind.
import assert from "node:assert";
import { swrCache, selectAll } from "../src/lib/swrCache";

async function main() {
  let loads = 0;
  const cache = swrCache<number>(50);
  const load = async () => { loads++; await new Promise((r) => setTimeout(r, 20)); return loads; };
  // First callers share one load.
  assert.deepStrictEqual(await Promise.all([cache.get("k", load), cache.get("k", load)]), [1, 1]);
  assert.strictEqual(await cache.get("k", load), 1);
  await new Promise((r) => setTimeout(r, 60));
  // Stale: served at once, reloaded behind.
  assert.strictEqual(await cache.get("k", load), 1);
  assert.strictEqual(loads, 2);
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(await cache.get("k", load), 2);
  // A failing background refresh keeps the stale value and is not unhandled.
  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(await cache.get("k", async () => { throw new Error("db down"); }), 2);
  await new Promise((r) => setTimeout(r, 10));
  cache.clear();
  await assert.rejects(cache.get("k", async () => { throw new Error("db down"); }), /db down/);

  // selectAll fetches a batch of pages at once and stops at the first short one in order.
  const pages: number[][] = [];
  const rows = await selectAll<number>(async (from, to) => { pages.push([from, to]); return { data: from < 2000 ? Array(1000).fill(0) : from === 2000 ? [1, 2] : [9], error: null }; }, (e) => { throw new Error(e.message); }, 4);
  assert.strictEqual(rows.length, 2002);
  assert.deepStrictEqual(pages, [[0, 999], [1000, 1999], [2000, 2999], [3000, 3999]]);
  console.log("check-swr-cache: OK");
}
main();
