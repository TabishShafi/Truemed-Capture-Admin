import type { RequisitionField } from "./types";
import { comparisonKeys } from "./consensus";

// Pure helpers, safe for both server (routes) and client (page.tsx) use.

/**
 * Current effective value: the latest human resolution, else the agreed
 * reading.
 *
 * For a 2-of-3 majority the value has to come from an engine that was ACTUALLY
 * in the majority — Engine A may be the lone dissenter, and blindly taking its
 * value would surface the one reading the other two contradicted.
 */
export function currentFieldValue(field: RequisitionField): string | boolean | null {
  const latest = field.resolutions[field.resolutions.length - 1];
  if (latest) {
    // Stored as jsonb; a row written before the PATCH route validated its body
    // could hold anything. Anything that is not a value reads as "not found".
    const v: unknown = latest.resolvedValue;
    return typeof v === "string" || typeof v === "boolean" ? v : null;
  }
  if (field.autoStatus === "match") return field.engineA.value;
  if (field.autoStatus === "majority") return majorityValue(field);
  return null;
}

function majorityValue(field: RequisitionField): string | boolean | null {
  const values = [field.engineA.value, field.engineB.value, field.engineC?.value ?? null];
  // Deliberately the SAME keys the consensus used. A separate, simpler
  // comparison here would disagree with it — "TEXAS" and "TX" form a majority
  // for voting purposes, so they must also form one when choosing what to
  // show, or the field displays a value no two engines actually agreed on.
  const keys = comparisonKeys(values, field.fieldType, field.name);
  for (let i = 0; i < values.length; i++) {
    if (keys.filter((k) => k === keys[i]).length >= 2) return values[i];
  }
  return field.engineA.value;
}

/**
 * Whether a field still needs a human. "majority" counts as resolved because
 * the configured rule is majority-wins — 2 of 3 agreeing is accepted without
 * review, and only a 3-way split stops for a person.
 */
export function isFieldResolved(field: RequisitionField): boolean {
  return field.autoStatus === "match" || field.autoStatus === "majority" || field.resolutions.length > 0;
}

/**
 * Insurance policies the reviewer REMOVED: their "<rank> — Payer" row saved
 * empty by a person (an extractor that simply found no payer removes
 * nothing). Returns the rank prefixes, e.g. "Secondary". A removed policy is
 * hidden on the review screen, left out of both order payloads, and its other
 * rows stop counting as unresolved — so the order carries only the payers
 * that remain. One definition, used by every one of those places.
 */
export function droppedPolicies(fields: RequisitionField[]): Set<string> {
  const out = new Set<string>();
  for (const f of fields) {
    if (f.section !== "Insurance" || !f.name.endsWith(" — Payer") || f.resolutions.length === 0) continue;
    const v = currentFieldValue(f);
    if (v === null || (typeof v === "string" && v.trim() === "")) out.add(f.name.slice(0, -" — Payer".length));
  }
  return out;
}

/** Whether a row belongs to a policy droppedPolicies() returned. */
export function inDroppedPolicy(field: RequisitionField, dropped: ReadonlySet<string>): boolean {
  return dropped.size > 0 && field.section === "Insurance" && dropped.has(field.name.split(" — ")[0]);
}
