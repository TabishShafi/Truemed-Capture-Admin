// Admin overview stats. SERVICE ROLE, SERVER ONLY.
//
// These are AGGREGATE counts, never a patient's field values, read only by a
// caller the route has already confirmed is facility_admin+ — the same
// posture as profiles.ts and facilities.ts, and for the same reason: an admin
// screen has no ReadScope-shaped session client to plumb through, and nothing
// here is a per-record read that RLS would need to filter.

import "server-only";
import { supabase } from "./supabase";
import { listFacilities } from "./facilities";
import type { RequisitionStatus, SubmitOutcome } from "./types";

/** The date-range control on Overview's trend chart only ever offers these. */
export const OVERVIEW_WINDOW_DAYS = [7, 14, 30] as const;
export type OverviewWindowDays = (typeof OVERVIEW_WINDOW_DAYS)[number];

export interface AdminOverview {
  scope: { facilityId: string | null; facilityName: string | null };
  /** Every status this facility's (or, for a super_admin, every facility's) queue holds. */
  queueByStatus: Record<RequisitionStatus, number>;
  people: { active: number; pendingInvites: number; deactivated: number };
  /** Only present for a system-wide (super_admin) view. */
  facilities?: { total: number; active: number };
  /**
   * Requisitions received per day, oldest first — exactly `days` entries
   * (today plus the `days - 1` before it, per the `days` argument to
   * getOverview()) — zero-filled the same way queueByStatus is, so a quiet
   * day is a real 0 rather than a missing bucket the chart has to guess about.
   *
   * `date` is a plain UTC calendar-day string ("2026-09-09"), not a real
   * timestamp. Bucketing is UTC-naive on purpose: nothing else in this file —
   * or in UsersPanel.tsx's fmtWhen() — does timezone-aware date math either,
   * so this doesn't introduce a new inconsistency, just doesn't fix an
   * existing one that's out of scope here.
   */
  intakeTrend: { date: string; count: number }[];
  /**
   * The one honest period-over-period delta this data supports — current
   * `days`-window vs the `days` before that, see buildIntakeDelta(). Every
   * OTHER Overview stat (needs attention, ready, processing, sent) is a
   * current snapshot with no stored history to compare against, so none of
   * them get a trend just to fill the space.
   */
  intakeDelta: { current: number; previous: number; pctChange: number | null };
  /**
   * Of the OPEN queue only — auto + review + exception, excluding
   * `processing` (not yet resolved) and `sent`. Once sent, a requisition's
   * status no longer says whether it was originally auto-verified or
   * review-flagged, so this deliberately doesn't claim to be a lifetime
   * rate — see the comment on autoVerified below for why extending it to
   * one would cost a cross-table query nobody asked for at that depth.
   * `rate` is null when the open queue is empty, not a fake 100%.
   */
  autoVerified: { rate: number | null; auto: number; openQueue: number };
  /**
   * Among requisitions that reached a REAL lab-transmission attempt —
   * excludes `dry_run` (transmission deliberately switched off) and
   * `not_configured` (never reached the lab at all), since counting either
   * would silently show a misleading rate depending on environment.
   * `rate` is null when there have been no real attempts yet.
   */
  dispatchSuccess: { rate: number | null; succeeded: number; attempted: number };
  /** Only present for a system-wide (super_admin) view — see getFacilityBreakdown(). */
  facilityBreakdown?: FacilityBreakdownRow[];
}

export interface FacilityBreakdownRow {
  facilityId: string;
  facilityName: string;
  total: number;
  needsAttention: number;
  todayIntake: number;
  /** null when the facility has no requisitions at all yet, not a fake 0%. */
  exceptionRate: number | null;
}

const EMPTY_STATUS_COUNTS: Record<RequisitionStatus, number> = {
  processing: 0,
  auto: 0,
  review: 0,
  exception: 0,
  sent: 0,
};

/**
 * `facilityId: null` means system-wide — only ever passed by a route that has
 * already confirmed the caller IS a super_admin (via scopeFacility in
 * lib/roles.ts).
 *
 * Reads the `status` column for every matching row and counts in JS rather
 * than issuing one query per status or standing up a Postgres view. Fine at
 * this scale — a facility's requisition count is in the hundreds, not
 * millions — because it is one column, not the whole row; if that stops being
 * true, this is the function to replace with a real aggregate query.
 */
export async function getOverview(facilityId: string | null, days: OverviewWindowDays = 7): Promise<AdminOverview> {
  // Widened from "status" to also carry created_at — same query, same round
  // trip, no new cost — so the trend chart below has something to bucket.
  let statusQuery = supabase().from("requisitions").select("status, created_at");
  if (facilityId) statusQuery = statusQuery.eq("facility_id", facilityId);
  const { data: statusRows, error: statusError } = await statusQuery;
  if (statusError) throw new Error(`getOverview (queue): ${statusError.message}`);

  const requisitionRows = (statusRows ?? []) as { status: RequisitionStatus; created_at: string }[];

  const queueByStatus = { ...EMPTY_STATUS_COUNTS };
  for (const row of requisitionRows) {
    queueByStatus[row.status] = (queueByStatus[row.status] ?? 0) + 1;
  }

  const intakeTrend = buildIntakeTrend(requisitionRows, days);
  const intakeDelta = buildIntakeDelta(requisitionRows, days);

  const openQueue = queueByStatus.auto + queueByStatus.review + queueByStatus.exception;
  const autoVerified = {
    rate: openQueue > 0 ? Math.round((queueByStatus.auto / openQueue) * 100) : null,
    auto: queueByStatus.auto,
    openQueue,
  };

  // Separate, targeted query: final_payload is a potentially large JSONB
  // blob, so it's only pulled for the rows that actually have one (status =
  // sent) rather than widening the query above for every row.
  //
  // Projected down to the one string this needs. The whole final_payload is
  // the lab order, the field list and the lab's response — tens of KB per row,
  // and the overview loaded every sent row's copy to read one word each.
  let sentQuery = supabase().from("requisitions").select("outcome:final_payload->submission->>outcome").eq("status", "sent");
  if (facilityId) sentQuery = sentQuery.eq("facility_id", facilityId);
  const { data: sentRows, error: sentError } = await sentQuery;
  if (sentError) throw new Error(`getOverview (dispatch): ${sentError.message}`);
  const dispatchSuccess = buildDispatchSuccess(
    ((sentRows ?? []) as unknown as { outcome: SubmitOutcome | null }[]).map((r) => ({
      final_payload: r.outcome ? { submission: { outcome: r.outcome } } : null,
    }))
  );

  let profileQuery = supabase().from("profiles").select("active, accepted_at");
  if (facilityId) profileQuery = profileQuery.eq("facility_id", facilityId);
  const { data: profileRows, error: profileError } = await profileQuery;
  if (profileError) throw new Error(`getOverview (people): ${profileError.message}`);

  const people = { active: 0, pendingInvites: 0, deactivated: 0 };
  for (const row of (profileRows ?? []) as { active: boolean; accepted_at: string | null }[]) {
    if (!row.active) people.deactivated++;
    else if (row.accepted_at === null) people.pendingInvites++;
    else people.active++;
  }

  let facilityName: string | null = null;
  let facilities: AdminOverview["facilities"];
  let facilityBreakdown: FacilityBreakdownRow[] | undefined;

  if (facilityId) {
    const { data } = await supabase().from("facilities").select("name").eq("id", facilityId).maybeSingle();
    facilityName = (data as { name: string } | null)?.name ?? null;
  } else {
    const { data: facilityRows, error: facilityError } = await supabase().from("facilities").select("active");
    if (facilityError) throw new Error(`getOverview (facilities): ${facilityError.message}`);
    const rows = (facilityRows ?? []) as { active: boolean }[];
    facilities = { total: rows.length, active: rows.filter((r) => r.active).length };
    facilityBreakdown = await getFacilityBreakdown();
  }

  return {
    scope: { facilityId, facilityName },
    queueByStatus,
    people,
    facilities,
    intakeTrend,
    intakeDelta,
    autoVerified,
    dispatchSuccess,
    facilityBreakdown,
  };
}

/**
 * Current-snapshot per-facility breakdown for the system-wide Overview view
 * and the Facilities list — both super_admin-only surfaces, so this takes no
 * facility scope of its own. One unscoped query (a superset of what
 * getOverview()'s own system-wide branch already fetches) joined against
 * listFacilities()'s names, rather than one query per facility.
 */
export async function getFacilityBreakdown(): Promise<FacilityBreakdownRow[]> {
  const [facilities, requisitionRows] = await Promise.all([
    listFacilities(),
    supabase()
      .from("requisitions")
      .select("facility_id, status, created_at")
      .then(({ data, error }) => {
        if (error) throw new Error(`getFacilityBreakdown: ${error.message}`);
        return (data ?? []) as { facility_id: string; status: RequisitionStatus; created_at: string }[];
      }),
  ]);

  const todayKey = new Date().toISOString().slice(0, 10);
  const byFacility = new Map<string, { total: number; needsAttention: number; todayIntake: number; exceptions: number }>();
  for (const row of requisitionRows) {
    const bucket = byFacility.get(row.facility_id) ?? { total: 0, needsAttention: 0, todayIntake: 0, exceptions: 0 };
    bucket.total++;
    if (row.status === "review" || row.status === "exception") bucket.needsAttention++;
    if (row.status === "exception") bucket.exceptions++;
    if (row.created_at.slice(0, 10) === todayKey) bucket.todayIntake++;
    byFacility.set(row.facility_id, bucket);
  }

  return facilities.map((f) => {
    const b = byFacility.get(f.id) ?? { total: 0, needsAttention: 0, todayIntake: 0, exceptions: 0 };
    return {
      facilityId: f.id,
      facilityName: f.name,
      total: b.total,
      needsAttention: b.needsAttention,
      todayIntake: b.todayIntake,
      exceptionRate: b.total > 0 ? Math.round((b.exceptions / b.total) * 100) : null,
    };
  });
}

/**
 * Real lab-transmission attempts only — see the AdminOverview.dispatchSuccess
 * doc comment for why dry_run/not_configured are excluded. `final_payload`
 * comes back as parsed JSON already; a row with no submission at all (should
 * not happen for status=sent, but the type is nullable end to end) is
 * skipped rather than counted as a failure it never actually was.
 */
function buildDispatchSuccess(
  rows: { final_payload: { submission?: { outcome?: SubmitOutcome } } | null }[]
): { rate: number | null; succeeded: number; attempted: number } {
  let succeeded = 0;
  let attempted = 0;
  for (const row of rows) {
    const outcome = row.final_payload?.submission?.outcome;
    if (!outcome || outcome === "dry_run" || outcome === "not_configured") continue;
    attempted++;
    if (outcome === "sent") succeeded++;
  }
  return { rate: attempted > 0 ? Math.round((succeeded / attempted) * 100) : null, succeeded, attempted };
}

/**
 * Zero-filled daily counts for the last `days` UTC calendar days, oldest
 * first (today plus the `days - 1` before it).
 *
 * Same zero-fill idea as EMPTY_STATUS_COUNTS above: a facility with a quiet
 * day should chart as a real 0, not a gap the caller has to invent one for.
 */
function buildIntakeTrend(rows: { created_at: string }[], days: OverviewWindowDays): { date: string; count: number }[] {
  const toDateKey = (iso: string) => iso.slice(0, 10); // "2026-09-09T..." -> "2026-09-09"

  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = toDateKey(row.created_at);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const result: { date: string; count: number }[] = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
    const key = toDateKey(d.toISOString());
    result.push({ date: key, count: counts.get(key) ?? 0 });
  }
  return result;
}

/**
 * Requisitions received in the last `days` UTC calendar days (same window as
 * buildIntakeTrend) against the `days` before that. Reuses the same rows
 * getOverview() already fetched — no second round trip. `pctChange` is null
 * rather than a divide-by-zero fiction when the previous window had nothing
 * in it to compare against.
 */
function buildIntakeDelta(
  rows: { created_at: string }[],
  days: OverviewWindowDays
): { current: number; previous: number; pctChange: number | null } {
  const today = new Date();
  const dayMs = 86_400_000;
  const currentStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1));
  const previousStart = currentStart - days * dayMs;

  let current = 0;
  let previous = 0;
  for (const row of rows) {
    const t = new Date(row.created_at).getTime();
    if (t >= currentStart) current++;
    else if (t >= previousStart) previous++;
  }

  const pctChange = previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;
  return { current, previous, pctChange };
}
