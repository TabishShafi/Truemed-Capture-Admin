// A per-process cache that never makes a request wait for a refresh: the
// first call for a key loads (callers arriving meanwhile share that load);
// after that, a value past its TTL is served as is and reloaded behind the
// request. Built for the compendium and ICD-10 indexes, whose reloads are
// dozens of database round-trips — on the request path they were the whole
// "Loading requisition…" wait, once an hour, for whoever opened first.
// ponytail: per-process, unbounded keys; fine for one index per facility.
export function swrCache<T>(ttlMs: number) {
  const values = new Map<string, { at: number; value: T }>();
  const loads = new Map<string, Promise<T>>();
  const refresh = (key: string, load: () => Promise<T>): Promise<T> => {
    let p = loads.get(key);
    if (!p) {
      p = load()
        .then((value) => { values.set(key, { at: Date.now(), value }); return value; })
        .finally(() => loads.delete(key));
      loads.set(key, p);
      // A background refresh that fails is not anyone's unhandled rejection;
      // the stale value stays and the next call retries.
      p.catch(() => {});
    }
    return p;
  };
  return {
    get(key: string, load: () => Promise<T>): Promise<T> {
      const hit = values.get(key);
      if (!hit) return refresh(key, load);
      if (Date.now() - hit.at >= ttlMs) void refresh(key, load);
      return Promise.resolve(hit.value);
    },
    clear: () => values.clear(),
  };
}

/**
 * Every row of a query. PostgREST answers at most 1,000 rows per request
 * (max_rows), so pages are fetched CONCURRENT batches of `width` rather than
 * one after another: the 75-page ICD-10 list took 30s of sequential round
 * trips to a hosted database, and one request's worth of pages takes one.
 * A page past the end comes back 200 and empty, so no count query is needed;
 * the first short page in order ends the read.
 */
export async function selectAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  onError: (error: { message: string }) => never,
  width = 16
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000 * width) {
    const batch = await Promise.all(Array.from({ length: width }, (_, i) => page(from + i * 1000, from + i * 1000 + 999)));
    for (const { data, error } of batch) {
      if (error) onError(error);
      rows.push(...(data ?? []));
      if (!data || data.length < 1000) return rows;
    }
  }
}
