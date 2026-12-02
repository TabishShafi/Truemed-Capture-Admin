// Reducto usage: the ledger of what each call billed (migration 0051), and the
// report the admin Usage tab reads. SERVICE ROLE, SERVER ONLY.
//
// Written at the three places Reducto bills: the split in the upload route,
// each requisition's extraction (uploadProcessor.ts), and "Retry extraction".
// A failed write never fails the upload — Reducto has billed by then either
// way — it is logged loudly instead.
//
// Pages are counted the way Reducto bills them: every page each call read.
// The split reads the whole file, then each order's pages are read again by its
// extraction (and again by a retry), so the pages read add up to more than the
// pages uploaded. An order's own figure is its extraction and retries; split
// pages count for the uploader, their facility and the totals.
//
// A split covers a whole uploaded file, so its credits are SHARED evenly
// across the requisitions that upload produced (the extract rows carrying the
// same upload_id). An upload that produced none (detection failed twice) keeps
// its split as "not attributed to a requisition"; it still counts for the
// uploader and their facility.

import "server-only";
import { supabase } from "./supabase";
import { selectAll } from "./swrCache";

export type UsageKind = "split" | "extract" | "retry";

export interface UsageRow {
  at: string;
  kind: UsageKind;
  deep: boolean;
  credits: number | null;
  pages: number | null;
  jobId: string | null;
  facilityId: string | null;
  userId: string | null;
  userEmail: string | null;
  uploadId: string | null;
  requisitionId: string | null;
}

/** Records one billed call. Never throws. */
export async function recordUsage(row: Omit<UsageRow, "at">): Promise<void> {
  try {
    const { error } = await supabase().from("reducto_usage").insert({
      kind: row.kind,
      deep: row.deep,
      credits: row.credits,
      pages: row.pages,
      job_id: row.jobId,
      facility_id: row.facilityId,
      user_id: row.userId,
      user_email: row.userEmail,
      upload_id: row.uploadId,
      requisition_id: row.requisitionId,
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error(`[usage] FAILED to record ${row.kind} (${row.credits ?? "?"} credits, requisition ${row.requisitionId ?? "-"}): ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ---- The report ------------------------------------------------------------

export interface RequisitionUsage {
  requisitionId: string;
  requisitionNumber: string | null;
  facilityId: string | null;
  userEmail: string | null;
  /** When its first extraction ran. */
  at: string;
  /** Pages read for this order: its extraction plus any retries. Null when no call reported a count. */
  pages: number | null;
  splitShare: number;
  extract: number;
  retry: number;
  retries: number;
  deep: boolean;
  total: number;
}

export interface UsageReport {
  from: string;
  to: string;
  totals: {
    credits: number;
    requisitions: number;
    perRequisition: number;
    split: number;
    extract: number;
    retry: number;
    deep: number;
    /** Calls Reducto billed without reporting a credit figure. */
    unknownCalls: number;
    /** Split credits of uploads that produced no requisition. */
    unattributed: number;
    /** Pages read, every call; and by kind. */
    pages: number;
    splitPages: number;
    extractPages: number;
    retryPages: number;
    /** Pages read per requisition, leaving out splits that produced none (as perRequisition does). */
    pagesPerRequisition: number;
    /** What one page read costs on average: credits over pages read. */
    creditsPerPage: number;
  };
  byDay: { day: string; credits: number; pages: number }[];
  byFacility: { facilityId: string | null; credits: number; pages: number; requisitions: number; perRequisition: number }[];
  byUser: { userId: string | null; userEmail: string | null; facilityId: string | null; credits: number; pages: number; uploads: number; retries: number }[];
  byRequisition: RequisitionUsage[];
}

const round = (n: number) => Math.round(n * 100) / 100;
const dayOf = (iso: string) => iso.slice(0, 10);

function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  while (d <= end && out.length < 800) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/**
 * Pure: the whole report from the ledger rows of a period. `numbers` maps
 * requisition ids to their order numbers (absent for a deleted requisition).
 */
export function buildUsageReport(rows: UsageRow[], from: string, to: string, numbers: Map<string, string | null> = new Map()): UsageReport {
  const credits = (r: UsageRow) => r.credits ?? 0;
  const pages = (r: UsageRow) => r.pages ?? 0;

  // Split shares: each upload's split credits over the requisitions it produced.
  const producedBy = new Map<string, Set<string>>();
  for (const r of rows) {
    if (r.kind === "extract" && r.uploadId && r.requisitionId) {
      if (!producedBy.has(r.uploadId)) producedBy.set(r.uploadId, new Set());
      producedBy.get(r.uploadId)!.add(r.requisitionId);
    }
  }
  const splitByUpload = new Map<string, number>();
  let unattributed = 0;
  let unattributedPages = 0;
  for (const r of rows) {
    if (r.kind !== "split") continue;
    if (r.uploadId && producedBy.get(r.uploadId)?.size) splitByUpload.set(r.uploadId, (splitByUpload.get(r.uploadId) ?? 0) + credits(r));
    else {
      unattributed += credits(r);
      unattributedPages += pages(r);
    }
  }

  const byReq = new Map<string, RequisitionUsage>();
  for (const r of rows) {
    if (!r.requisitionId || r.kind === "split") continue;
    let u = byReq.get(r.requisitionId);
    if (!u) {
      u = { requisitionId: r.requisitionId, requisitionNumber: numbers.get(r.requisitionId) ?? null, facilityId: r.facilityId, userEmail: r.userEmail, at: r.at, pages: null, splitShare: 0, extract: 0, retry: 0, retries: 0, deep: false, total: 0 };
      byReq.set(r.requisitionId, u);
    }
    if (r.kind === "extract") {
      u.extract += credits(r);
      u.at = r.at < u.at ? r.at : u.at;
      u.userEmail = r.userEmail ?? u.userEmail;
      if (r.uploadId && splitByUpload.has(r.uploadId)) u.splitShare = splitByUpload.get(r.uploadId)! / producedBy.get(r.uploadId)!.size;
    } else {
      u.retry += credits(r);
      u.retries++;
    }
    if (r.pages !== null) u.pages = (u.pages ?? 0) + r.pages;
    u.deep ||= r.deep;
  }
  const byRequisition = [...byReq.values()]
    .map((u) => ({ ...u, splitShare: round(u.splitShare), extract: round(u.extract), retry: round(u.retry), total: round(u.splitShare + u.extract + u.retry) }))
    .sort((a, b) => (a.at < b.at ? 1 : -1));

  // Facilities and users carry every row, split included — whoever uploaded
  // the file caused its split.
  const facilities = new Map<string | null, { credits: number; pages: number; reqs: Set<string> }>();
  const users = new Map<string | null, { userEmail: string | null; facilityId: string | null; credits: number; pages: number; uploads: Set<string>; retries: number }>();
  const days = new Map<string, { credits: number; pages: number }>();
  let split = 0, extract = 0, retry = 0, deep = 0, unknownCalls = 0, total = 0;
  let splitPages = 0, extractPages = 0, retryPages = 0;
  for (const r of rows) {
    const c = credits(r);
    const p = pages(r);
    total += c;
    if (r.kind === "split") {
      split += c;
      splitPages += p;
    } else if (r.kind === "extract") {
      extract += c;
      extractPages += p;
    } else {
      retry += c;
      retryPages += p;
    }
    if (r.deep) deep += c;
    if (r.credits === null) unknownCalls++;
    const d = days.get(dayOf(r.at)) ?? { credits: 0, pages: 0 };
    d.credits += c;
    d.pages += p;
    days.set(dayOf(r.at), d);

    const f = facilities.get(r.facilityId) ?? { credits: 0, pages: 0, reqs: new Set<string>() };
    f.credits += c;
    f.pages += p;
    if (r.requisitionId && r.kind !== "split") f.reqs.add(r.requisitionId);
    facilities.set(r.facilityId, f);

    const u = users.get(r.userId) ?? { userEmail: r.userEmail, facilityId: r.facilityId, credits: 0, pages: 0, uploads: new Set<string>(), retries: 0 };
    u.credits += c;
    u.pages += p;
    if (r.uploadId && r.kind !== "retry") u.uploads.add(r.uploadId);
    if (r.kind === "retry") u.retries++;
    users.set(r.userId, u);
  }

  const requisitions = byReq.size;
  const totalPages = splitPages + extractPages + retryPages;
  return {
    from,
    to,
    totals: {
      credits: round(total),
      requisitions,
      perRequisition: requisitions ? round((total - unattributed) / requisitions) : 0,
      split: round(split),
      extract: round(extract),
      retry: round(retry),
      deep: round(deep),
      unknownCalls,
      unattributed: round(unattributed),
      pages: totalPages,
      splitPages,
      extractPages,
      retryPages,
      pagesPerRequisition: requisitions ? round((totalPages - unattributedPages) / requisitions) : 0,
      creditsPerPage: totalPages ? round(total / totalPages) : 0,
    },
    byDay: daysBetween(from, to).map((day) => ({ day, credits: round(days.get(day)?.credits ?? 0), pages: days.get(day)?.pages ?? 0 })),
    byFacility: [...facilities.entries()]
      .map(([facilityId, f]) => ({ facilityId, credits: round(f.credits), pages: f.pages, requisitions: f.reqs.size, perRequisition: f.reqs.size ? round(f.credits / f.reqs.size) : 0 }))
      .sort((a, b) => b.credits - a.credits),
    byUser: [...users.entries()]
      .map(([userId, u]) => ({ userId, userEmail: u.userEmail, facilityId: u.facilityId, credits: round(u.credits), pages: u.pages, uploads: u.uploads.size, retries: u.retries }))
      .sort((a, b) => b.credits - a.credits),
    byRequisition,
  };
}

// ---- Reads -----------------------------------------------------------------

export interface UsageFilters {
  /** Inclusive UTC days, "2026-09-01". */
  from: string;
  to: string;
  facilityId?: string | null;
  userId?: string | null;
}

interface DbRow {
  at: string;
  kind: UsageKind;
  deep: boolean;
  credits: string | number | null;
  pages: number | null;
  job_id: string | null;
  facility_id: string | null;
  user_id: string | null;
  user_email: string | null;
  upload_id: string | null;
  requisition_id: string | null;
}

function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Every ledger row of the period, oldest first. */
export async function listUsage(f: UsageFilters): Promise<UsageRow[]> {
  const rows = await selectAll<DbRow>(
    (from, to) => {
      let q = supabase()
        .from("reducto_usage")
        .select("at, kind, deep, credits, pages, job_id, facility_id, user_id, user_email, upload_id, requisition_id")
        .gte("at", f.from)
        .lt("at", nextDay(f.to))
        .order("at")
        .order("id")
        .range(from, to);
      if (f.facilityId) q = q.eq("facility_id", f.facilityId);
      if (f.userId) q = q.eq("user_id", f.userId);
      return q;
    },
    (error) => {
      throw new Error(`listUsage: ${error.message}`);
    },
    4
  );
  return rows.map((r) => ({
    at: r.at,
    kind: r.kind,
    deep: r.deep,
    // numeric comes back from PostgREST as a string.
    credits: r.credits === null ? null : Number(r.credits),
    pages: r.pages,
    jobId: r.job_id,
    facilityId: r.facility_id,
    userId: r.user_id,
    userEmail: r.user_email,
    uploadId: r.upload_id,
    requisitionId: r.requisition_id,
  }));
}

/** Order numbers for requisition ids; a deleted requisition is simply absent. */
export async function requisitionNumbers(ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await supabase().from("requisitions").select("id, requisition_number").in("id", ids.slice(i, i + 300));
    if (error) throw new Error(`requisitionNumbers: ${error.message}`);
    for (const r of (data ?? []) as { id: string; requisition_number: string | null }[]) out.set(r.id, r.requisition_number);
  }
  return out;
}

export async function loadUsageReport(f: UsageFilters): Promise<UsageReport> {
  const rows = await listUsage(f);
  const ids = [...new Set(rows.map((r) => r.requisitionId).filter((id): id is string => Boolean(id)))];
  return buildUsageReport(rows, f.from, f.to, await requisitionNumbers(ids));
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The longest period one report covers — the ledger keeps two years. */
const MAX_DAYS = 731;

/**
 * Reads ?from/?to/?facilityId/?userId into usage filters, or a 400. Shared with
 * the CSV export. The default period is the last 30 days, today included.
 */
export function usageFilters(params: URLSearchParams): UsageFilters | Response {
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const from = params.get("from") || monthAgo;
  const to = params.get("to") || today;
  if (!DAY.test(from) || !DAY.test(to)) return Response.json({ error: "from and to must be dates like 2026-09-01" }, { status: 400 });
  if (from > to) return Response.json({ error: "from must be on or before to" }, { status: 400 });
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS) return Response.json({ error: "Choose a period of two years or less" }, { status: 400 });
  const facilityId = params.get("facilityId") || null;
  const userId = params.get("userId") || null;
  if ((facilityId && !UUID.test(facilityId)) || (userId && !UUID.test(userId))) return Response.json({ error: "Invalid facility or user" }, { status: 400 });
  return { from, to, facilityId, userId };
}
