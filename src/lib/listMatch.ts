// Aligning the same real-world item across three engines' readings of it.
//
// The engines find the same test, they just write it down differently:
// "Wound/Infection w/ABX", "Wound/Infection w/ ABX", "Wound/Infection". A
// matcher that requires one string to contain another fails on the middle one
// for a single space, and the reviewer then sees the same test as three
// separate rows — two of them looking like an engine invented something.
//
// Two changes fix that class of failure:
//
//   1. Compare on letters and digits only, so spacing and punctuation stop
//      mattering. "w/ABX" and "w/ ABX" become the same string.
//   2. Match GLOBALLY best-first rather than greedily first-fit. Greedy
//      matching lets an early weak pairing consume an entry that a later item
//      matched far better — with short names like "Wound" against a list
//      containing both "Wound" and "Wound/Infection w/ABX", first-fit picks
//      whichever happens to come first.
//
// Deliberately conservative: below the threshold, items stay unmatched and
// become their own row. A false merge hides a real disagreement between
// engines, which is worse than an extra row a human can dismiss at a glance.

/** Letters and digits only — punctuation and spacing are pure noise here. */
export function compactName(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Meaningful words. One-character tokens are dropped because the "w" in
 * "w/ABX" is a connector, not content — left in, it makes any two tests that
 * both say "with" look 25% alike.
 */
function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
}

/**
 * How alike two names are, 0 to 1.
 *
 * Containment is scaled by length ratio so a short fragment can't claim a long
 * name: "UTI" inside "UTI Plus w/ABX" scores low, while "Wound/Infection"
 * inside "Wound/Infection w/ABX" scores high. The token score (Dice
 * coefficient) catches reorderings and dropped qualifiers that containment
 * misses; the better of the two wins.
 */
export function nameSimilarity(a: string, b: string): number {
  const ca = compactName(a);
  const cb = compactName(b);
  if (!ca || !cb) return 0;
  if (ca === cb) return 1;

  let containment = 0;
  if (ca.includes(cb) || cb.includes(ca)) {
    containment = 0.9 * (Math.min(ca.length, cb.length) / Math.max(ca.length, cb.length));
  }

  const ta = tokens(a);
  const tb = tokens(b);
  let dice = 0;
  if (ta.length && tb.length) {
    const setB = new Set(tb);
    const shared = ta.filter((t) => setB.has(t)).length;
    dice = (2 * shared) / (ta.length + tb.length);
  }

  return Math.max(containment, dice);
}

/**
 * Same item, written differently. Tuned against real readings: it accepts a
 * dropped qualifier ("Wound/Infection" vs "Wound/Infection w/ABX") and rejects
 * two genuinely different panels that share a suffix ("UTI Plus w/ABX" vs
 * "Wound/Infection w/ABX").
 */
export const NAME_MATCH_THRESHOLD = 0.6;

/**
 * Pairs entries between two lists, strongest match first.
 *
 * Returns index pairs; anything unpaired is left for the caller to render as
 * its own row. Ties resolve by original order, so the result is deterministic
 * for a given input — the same document must not align differently run to run.
 */
export function bestPairs<A, B>(
  left: A[],
  right: B[],
  nameOf: (item: A | B) => string | null,
  threshold: number = NAME_MATCH_THRESHOLD
): Array<[number, number]> {
  const scored: Array<{ i: number; j: number; score: number }> = [];

  for (let i = 0; i < left.length; i++) {
    const nameA = nameOf(left[i]);
    if (!nameA) continue;
    for (let j = 0; j < right.length; j++) {
      const nameB = nameOf(right[j]);
      if (!nameB) continue;
      const score = nameSimilarity(nameA, nameB);
      if (score >= threshold) scored.push({ i, j, score });
    }
  }

  scored.sort((x, y) => y.score - x.score || x.i - y.i || x.j - y.j);

  const usedLeft = new Set<number>();
  const usedRight = new Set<number>();
  const pairs: Array<[number, number]> = [];
  for (const { i, j } of scored) {
    if (usedLeft.has(i) || usedRight.has(j)) continue;
    usedLeft.add(i);
    usedRight.add(j);
    pairs.push([i, j]);
  }
  return pairs;
}

/**
 * Aligns three engines' lists into rows of [a, b, c], where a row holds the
 * different readings of one item and `null` means that engine didn't find it.
 *
 * C is matched against the A/B row rather than against A alone — scored on
 * whichever readings the row already has and taking the best. If Engine A
 * missed a test that B and C both found, C still lands on B's row instead of
 * starting a third.
 */
export function alignThree<T>(
  aList: T[],
  bList: T[],
  cList: T[],
  nameOf: (item: T) => string | null,
  threshold: number = NAME_MATCH_THRESHOLD
): Array<[T | null, T | null, T | null]> {
  const rows: Array<[T | null, T | null, T | null]> = [];

  const abPairs = new Map(bestPairs(aList, bList, nameOf as (i: T) => string | null, threshold));
  const pairedB = new Set(abPairs.values());

  for (let i = 0; i < aList.length; i++) {
    const j = abPairs.get(i);
    rows.push([aList[i], j === undefined ? null : bList[j], null]);
  }
  for (let j = 0; j < bList.length; j++) {
    if (!pairedB.has(j)) rows.push([null, bList[j], null]);
  }

  // Score C against the whole row, not just one side.
  const rowName = (row: [T | null, T | null, T | null]): string | null => {
    const present = [row[0], row[1]].filter((x): x is T => x !== null).map(nameOf).filter(Boolean) as string[];
    return present[0] ?? null;
  };
  const scored: Array<{ r: number; k: number; score: number }> = [];
  for (let r = 0; r < rows.length; r++) {
    for (let k = 0; k < cList.length; k++) {
      const nameC = nameOf(cList[k]);
      if (!nameC) continue;
      const best = Math.max(
        ...[rows[r][0], rows[r][1]]
          .filter((x): x is T => x !== null)
          .map((x) => {
            const n = nameOf(x);
            return n ? nameSimilarity(n, nameC) : 0;
          }),
        rowName(rows[r]) ? 0 : 0
      );
      if (best >= threshold) scored.push({ r, k, score: best });
    }
  }
  scored.sort((x, y) => y.score - x.score || x.r - y.r || x.k - y.k);

  const usedRow = new Set<number>();
  const usedC = new Set<number>();
  for (const { r, k } of scored) {
    if (usedRow.has(r) || usedC.has(k)) continue;
    usedRow.add(r);
    usedC.add(k);
    rows[r][2] = cList[k];
  }
  for (let k = 0; k < cList.length; k++) {
    if (!usedC.has(k)) rows.push([null, null, cList[k]]);
  }

  return rows;
}
