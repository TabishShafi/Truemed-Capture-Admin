// Requisition repository, backed by Supabase Postgres.
//
// Replaces the data/db.json store. The seven exported functions keep the exact
// signatures they had, so none of the eleven callers changed — the storage
// swap really was a storage swap.
//
// Three problems the file store had are gone structurally rather than fixed:
//
//   - Requisition numbering was a counter read and incremented under an
//     in-process lock. Two module instances (Fast Refresh creates them
//     routinely) meant two locks and no mutual exclusion. It is now a Postgres
//     identity column.
//   - Writes went to a temp file named per-process and renamed into place;
//     concurrent writers collided and one hit ENOENT. Transactions replace it.
//   - Every queue poll re-read and re-parsed the whole database including all
//     fields of all requisitions. The queue now reads one aggregated row each.

import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import type { ReadScope } from "./auth";
import {
  toField,
  toFieldsPayload,
  toRequisition,
  toRequisitionColumns,
  type FieldRow,
  type RequisitionRow,
} from "./requisitionMapper";
import type { FieldResolution, Requisition, RequisitionField, RequisitionStatus } from "./types";

export type {
  AutoStatus,
  Citation,
  EngineReading,
  EngineStatus,
  FieldResolution,
  FieldType,
  Requisition,
  RequisitionField,
  RequisitionStatus,
  ResolvedSource,
} from "./types";

/** Nested select that pulls a field and its resolutions in one round trip. */
const FIELD_SELECT = "*, field_resolutions(*)";

/**
 * Queue columns, named explicitly instead of `*`.
 *
 * The view still carries engine_a_raw_response / engine_b_raw_response /
 * final_payload via its frozen `r.*`; on legacy rows those are megabytes of
 * OCR output the queue never renders. Naming the columns keeps them out of
 * every poll regardless of what the view happens to expose.
 */
const QUEUE_SELECT =
  "id, facility_id, requisition_number, original_filename, file_path, mime_type, " +
  "upload_id, sequence, total, page_from, page_to, page_renders, processing_ms, " +
  "status, engine_a_status, engine_b_status, engine_c_status, " +
  "engine_a_error, engine_b_error, engine_c_error, adjudicator_error, " +
  "mark_audit, approved_by, approved_at, created_at, updated_at, " +
  "total_fields, matched_fields, conflict_fields, resolved_fields, submission_outcome, " +
  // document_confidence has been in the view since 0010 but was never selected,
  // so the queue's confidence chip never rendered. The rest are 0038's.
  "document_confidence, patient_last, patient_first, patient_dob, facility_name";

/**
 * In-process cache for the queue listing.
 *
 * The queue polls every ~2.5s, often from more than one tab, and every
 * database round trip costs ~250ms of pure network latency. Caching the
 * in-flight promise (not just the result) collapses concurrent polls into one
 * request. Every mutator below busts it, so a write is visible on the next
 * poll rather than after the TTL.
 */
const LIST_TTL_MS = 2_500;
export const LIST_LIMIT = 1000;
const listCache = new Map<string, { at: number; promise: Promise<Requisition[]> }>();

/**
 * Cache key. THE most dangerous line in the tenancy change.
 *
 * The old key was a display filter alone. That was correct while every caller saw
 * every row, and became a cross-tenant READ the moment they didn't: the first
 * facility to poll fills the entry, the next facility's poll is served that
 * facility's patients straight out of this Map, and the database is never
 * consulted — so RLS is never given the chance to say no. A correct policy set
 * and a correct client would both be bypassed by an in-process cache.
 *
 * Keyed by the USER rather than the facility. Facility-keying would also be
 * correct and would collapse ten reviewers at one site into one query, but the
 * win this cache was actually written for is collapsing ONE person's several
 * open tabs, which user-keying keeps in full. The difference is a handful of
 * extra queries every 2.5s against a key that cannot be wrong for any reason —
 * including a bug in facility resolution.
 *
 * Role and facility are in the key too. They cannot change without the user id
 * staying the same, so they buy nothing on their own, but they make the key say
 * what it separates and a promotion mid-session cannot serve 2.5s of the old
 * single-facility queue.
 */
function listCacheKey(scope: ReadScope): string {
  return `${scope.user.id}|${scope.role}|${scope.facilityId ?? "all"}`;
}

/**
 * Clears every key, not just the writer's.
 *
 * Over-invalidating across facilities costs one extra query and can never serve
 * the wrong rows. Clearing only the writer's keys is a correctness decision that
 * would have to be re-made every time a mutator is added.
 */
function bustListCache(): void {
  listCache.clear();
}

function fail(context: string, error: { message: string } | null): never {
  throw new Error(`${context}: ${error?.message ?? "unknown error"}`);
}

/**
 * Queue listing.
 *
 * Deliberately does NOT load fields. The queue polls every 3 seconds and only
 * needs each requisition's summary counts, which the requisition_queue view
 * aggregates in the database. Loading fields here was the single most
 * expensive thing the old store did.
 *
 * `fields` comes back empty; consumers that need real fields call
 * getRequisition. The summary counts ride along as extra properties the queue
 * UI reads.
 */
export async function listRequisitions(scope: ReadScope): Promise<Requisition[]> {
  const cacheKey = listCacheKey(scope);
  const cached = listCache.get(cacheKey);
  if (cached && Date.now() - cached.at < LIST_TTL_MS) return cached.promise;

  const promise = fetchRequisitionList(scope);
  listCache.set(cacheKey, { at: Date.now(), promise });
  // A failed fetch must not be served for the next 2.5s.
  promise.catch(() => listCache.delete(cacheKey));
  return promise;
}

async function fetchRequisitionList(scope: ReadScope): Promise<Requisition[]> {
  // Runs on scope.read — the caller's own cookie-bound client — so the facility
  // boundary is enforced by Postgres, not by remembering a filter here. The
  // view is security_invoker (migration 0015) precisely so that reaches through
  // it; without that it would run as its owner and every policy would be
  // bypassed on this exact query.
  const query = scope.read.from("requisition_queue").select(QUEUE_SELECT);

  // Explicit, because PostgREST silently caps at 1000 rows and the queue would
  // otherwise be quietly missing the oldest records with nothing to say so.
  // ponytail: a hard cap with a warning, not pagination; add cursor paging
  // (route ?before=, Worklist "Load more") when a facility nears it.
  const { data, error } = await query.order("created_at", { ascending: false }).limit(LIST_LIMIT);

  if (error) fail("listRequisitions", error);
  if ((data ?? []).length >= LIST_LIMIT) {
    console.warn(`[queue] listing hit the ${LIST_LIMIT}-row cap for ${scope.facilityId ?? "all facilities"} — older rows are not shown`);
  }

  return (data ?? []).map((row) => {
    // The named-column select defeats supabase-js's row inference; the mapper
    // validates what it actually needs.
    const requisition = toRequisition(row as unknown as RequisitionRow, []);
    const summary = row as unknown as {
      total_fields: number;
      matched_fields: number;
      conflict_fields: number;
      resolved_fields: number;
    };
    return Object.assign(requisition, {
      fieldSummary: {
        total: summary.total_fields ?? 0,
        matched: summary.matched_fields ?? 0,
        conflicts: summary.conflict_fields ?? 0,
        resolved: summary.resolved_fields ?? 0,
      },
    });
  });
}

/**
 * Full requisition including every field and its resolution history.
 *
 * ONE round trip, not three. Every call to this database costs ~250ms in
 * network latency regardless of how trivial the query is (a `select id limit 1`
 * measures the same as the aggregate view), so the number of round trips — not
 * query complexity — is what the user actually feels. PostgREST embeds the
 * whole tree in a single request.
 */
export async function getRequisition(scope: ReadScope, id: string): Promise<Requisition | undefined> {
  // A requisition in another facility comes back undefined — identical to one
  // that does not exist. Every caller's existing "Requisition not found" 404 is
  // therefore already the right answer, and none of them change. It is also the
  // right answer to give: a 403 would confirm the record exists.
  return readRequisition(scope.read, id, "getRequisition");
}

/**
 * The same read, UNSCOPED, under the service role. BYPASSES RLS.
 *
 * For the detached extraction only — reductoExtraction.ts runs tens of
 * seconds after the HTTP response has gone out, with no
 * cookie and therefore no session to scope by. They operate on a requisition id
 * a scoped caller already handed them.
 *
 * eslint.config.mjs forbids importing this name from src/app/**. A route that
 * wants a requisition wants getRequisition(scope, id).
 */
export async function getRequisitionUnscoped(id: string): Promise<Requisition | undefined> {
  return readRequisition(supabase(), id, "getRequisitionUnscoped");
}

async function readRequisition(
  client: SupabaseClient,
  id: string,
  context: string
): Promise<Requisition | undefined> {
  const { data: row, error } = await client
    .from("requisitions")
    .select(`*, requisition_fields(${FIELD_SELECT})`)
    .eq("id", id)
    .maybeSingle();

  if (error) fail(context, error);
  if (!row) return undefined;

  const fieldRows = ((row as unknown as { requisition_fields?: FieldRow[] }).requisition_fields ?? []) as FieldRow[];
  return toRequisition(row as RequisitionRow, fieldRows.map(toField));
}

export async function insertRequisition(req: Requisition, facilityId: string): Promise<Requisition> {
  // requisition_number is assigned by the BEFORE INSERT trigger (migration
  // 0013) and must not be sent.
  //
  // facility_id is a separate argument rather than read off `req` so the caller
  // has been through a scope and cannot name a facility the session never
  // proved it was in. toRequisitionColumns deliberately does not emit it — see
  // the note there.
  const columns = {
    id: req.id,
    facility_id: facilityId,
    ...toRequisitionColumns(req),
    created_at: req.createdAt,
  };

  const { data, error } = await supabase()
    .from("requisitions")
    .insert(columns)
    .select("*")
    .single();

  if (error) fail("insertRequisition", error);

  // Uploads insert a bare requisition and let extraction fill it in, so this
  // second round trip is usually skipped entirely.
  if (req.fields.length > 0) await replaceFields(req.id, req.fields, facilityId);

  bustListCache();
  return toRequisition(data as RequisitionRow, req.fields);
}

/**
 * Replaces a requisition's entire field list in ONE transaction.
 *
 * A client-side delete-then-insert would leave the requisition with no fields
 * at all if the connection dropped in between — and dropped connections are
 * already a known failure mode here. The RPC makes it atomic.
 */
async function replaceFields(
  requisitionId: string,
  fields: RequisitionField[],
  facilityId: string | null
): Promise<void> {
  const { error } = await supabase().rpc("replace_requisition_fields", {
    p_requisition_id: requisitionId,
    p_fields: toFieldsPayload(fields),
    // The facility the caller proved it was in, or null for a trusted caller
    // (the detached pipeline) asserting nothing. Not decoration: this RPC runs
    // IN PARALLEL with the scoped UPDATE below, so without a guard inside the
    // function a cross-facility field replacement would already have committed
    // by the time the UPDATE reported that the row was not the caller's.
    p_facility_id: facilityId,
  });
  if (error) fail("replaceFields", error);
}

/**
 * Narrows a SERVICE-ROLE mutation to what `scope` may touch.
 *
 * Reads run on scope.read, where Postgres enforces the boundary. Writes stay on
 * the service role by decision — the extraction pipeline has no session — and
 * the service role bypasses RLS, so for a write THIS FUNCTION IS the facility
 * boundary and nothing else is.
 *
 * Every scoped mutation below goes through it, which makes the review question
 * "does every write call scoped()?" — a handful of call sites in one file —
 * rather than "did anyone forget an .eq() somewhere in the codebase".
 *
 * Typed structurally against the filter builder rather than importing
 * PostgrestFilterBuilder's five type parameters, which move between minor
 * versions of supabase-js.
 */
function scoped<B extends { eq(column: string, value: string): B }>(query: B, scope: ReadScope): B {
  // TrueMed staff genuinely cross facilities. That is recorded by the caller as
  // cross_facility_view, not prevented here.
  if (scope.facilityId === null) return query;
  return query.eq("facility_id", scope.facilityId);
}

/**
 * `precondition` makes the UPDATE conditional on the row's CURRENT state, so
 * two callers racing for the same transition (two reviewers approving, two
 * retries) cannot both win: the second one matches zero rows and gets
 * `undefined` back. This is the only concurrency control on clinical actions;
 * there is no lock and no lease.
 */
export interface UpdatePrecondition {
  statusIn: RequisitionStatus[];
  approvedAtNull?: boolean;
}

export async function updateRequisition(
  scope: ReadScope,
  id: string,
  patch: Partial<Requisition>,
  precondition?: UpdatePrecondition
): Promise<Requisition | undefined> {
  const columns = toRequisitionColumns(patch);

  // A fields-only patch has nothing left to write; skip the no-op UPDATE
  // rather than sending an empty one.
  if (Object.keys(columns).length === 0) {
    // Fields are a separate table, so they take the transactional path rather
    // than riding along as a column.
    if (patch.fields) await replaceFields(id, patch.fields, scope.facilityId);
    bustListCache();
    return getRequisition(scope, id);
  }

  // Returning the updated row from the UPDATE itself avoids a follow-up read.
  // Fields are returned only when this call actually changed them; otherwise
  // the caller already has them and re-fetching would cost another 250ms for
  // data nobody asked for.
  //
  // The field replacement and the row update touch different tables and
  // neither depends on the other's result, so they run in parallel — each is
  // a full network round trip, and sequencing them doubled the latency of
  // every extraction-completion write.
  const selectClause = patch.fields ? "*" : `*, requisition_fields(${FIELD_SELECT})`;
  let update = scoped(supabase().from("requisitions").update(columns).eq("id", id), scope);
  if (precondition) {
    update = update.in("status", precondition.statusIn);
    if (precondition.approvedAtNull) update = update.is("approved_at", null);
  }
  const [, { data, error }] = await Promise.all([
    patch.fields ? replaceFields(id, patch.fields, scope.facilityId) : Promise.resolve(),
    update.select(selectClause).maybeSingle(),
  ]);

  bustListCache();
  if (error) fail("updateRequisition", error);
  if (!data) return undefined;

  // The select clause is built at runtime, so supabase-js can't infer the row
  // shape; the mapper validates what it actually needs.
  const row = data as unknown as RequisitionRow & { requisition_fields?: FieldRow[] };
  return toRequisition(row, patch.fields ?? (row.requisition_fields ?? []).map(toField));
}

/**
 * The same update, UNSCOPED, under the service role. BYPASSES RLS.
 *
 * For the detached extraction pipeline only, which writes results back tens of
 * seconds after the response went out and has no session to scope by. Passes a
 * null facility to the RPC, which is that function's "trusted caller asserting
 * nothing" signal.
 *
 * eslint.config.mjs forbids importing this name from src/app/**.
 */
export async function updateRequisitionUnscoped(
  id: string,
  patch: Partial<Requisition>
): Promise<Requisition | undefined> {
  const columns = toRequisitionColumns(patch);

  if (Object.keys(columns).length === 0) {
    if (patch.fields) await replaceFields(id, patch.fields, null);
    bustListCache();
    return getRequisitionUnscoped(id);
  }

  const selectClause = patch.fields ? "*" : `*, requisition_fields(${FIELD_SELECT})`;
  const [, { data, error }] = await Promise.all([
    patch.fields ? replaceFields(id, patch.fields, null) : Promise.resolve(),
    supabase().from("requisitions").update(columns).eq("id", id).select(selectClause).maybeSingle(),
  ]);

  bustListCache();
  if (error) fail("updateRequisitionUnscoped", error);
  if (!data) return undefined;

  const row = data as unknown as RequisitionRow & { requisition_fields?: FieldRow[] };
  return toRequisition(row, patch.fields ?? (row.requisition_fields ?? []).map(toField));
}

/**
 * Appends a resolution. Never updates one — the current value of a field is
 * the latest row, and the rows before it are the audit trail. UPDATE and
 * DELETE are revoked on this table so that isn't merely a convention.
 *
 * Takes a scope for the read-back rather than for a facility check of its own:
 * every caller has already established that this field belongs to a requisition
 * the scope could see, by calling getRequisition(scope, id) and then confirming
 * the field is in its list. Re-checking here would be a third round trip on
 * every click in the review workspace, which is the exact cost the note below
 * explains was removed on purpose.
 */
export async function addFieldResolution(
  scope: ReadScope,
  requisitionId: string,
  fieldId: string,
  resolution: FieldResolution
): Promise<RequisitionField | undefined> {
  const { error } = await supabase().from("field_resolutions").insert({
    id: resolution.id || randomUUID(),
    field_id: fieldId,
    resolved_value: resolution.resolvedValue,
    resolved_source: resolution.resolvedSource,
    resolved_by: resolution.resolvedBy,
    resolved_at: resolution.resolvedAt,
  });

  if (error) fail("addFieldResolution", error);
  bustListCache(); // resolved counts in the queue come from this table

  // The parent's updated_at is deliberately NOT touched here. It was a third
  // round trip — ~250ms added to every single click in the review workspace —
  // to refresh a timestamp the queue only uses for display. The resolution row
  // carries its own resolved_at, which is the authoritative record.
  const { data, error: readError } = await scope.read
    .from("requisition_fields")
    .select(FIELD_SELECT)
    .eq("id", fieldId)
    .maybeSingle();

  if (readError) fail("addFieldResolution read-back", readError);
  return data ? toField(data as FieldRow) : undefined;
}

/**
 * The panel an ordered test goes out under — the reviewer's pick (types.ts
 * EngineReading.panel). Same caller contract as addFieldResolution.
 * ponytail: overwrites engine_a.panel in place, so only the latest pick is kept
 * (each pick is in the audit log); a column with history if that ever matters.
 */
export async function setFieldPanel(scope: ReadScope, field: RequisitionField, panel: string | null): Promise<RequisitionField | undefined> {
  const { error } = await supabase().from("requisition_fields").update({ engine_a: { ...field.engineA, panel } }).eq("id", field.id);
  if (error) fail("setFieldPanel", error);
  const { data, error: readError } = await scope.read.from("requisition_fields").select(FIELD_SELECT).eq("id", field.id).maybeSingle();
  if (readError) fail("setFieldPanel read-back", readError);
  return data ? toField(data as FieldRow) : undefined;
}

/** Removes one requisition. Returns false when it wasn't there to begin with. */
export async function deleteRequisition(scope: ReadScope, id: string): Promise<boolean> {
  // Fields and resolutions go with it via ON DELETE CASCADE.
  //
  // Returns false for another facility's id exactly as it does for one that
  // never existed — the caller's 404 is already the right answer, and a 403
  // would confirm the record is real.
  const { data, error } = await scoped(
    supabase().from("requisitions").delete().eq("id", id),
    scope
  ).select("id");
  if (error) fail("deleteRequisition", error);
  bustListCache();
  return (data ?? []).length > 0;
}

/**
 * Removes a specific set of requisitions. Returns how many were removed.
 *
 * Replaced an unfiltered "delete everything": the caller decides the set, so
 * rows still processing can be left alone. An empty list is a no-op rather than a
 * catastrophe — with a `.in()` filter that is what Postgres does anyway, but
 * the early return makes it true by construction rather than by luck.
 */
export async function deleteRequisitionsByIds(scope: ReadScope, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;

  // Scoped as well as enumerated. The caller builds `ids` from a list it just
  // read, so they are already this facility's — but this is the endpoint that
  // empties a queue, and "the caller passed the right ids" is not a property
  // worth resting a bulk delete on.
  //
  // In chunks: an `in` list of a few thousand uuids is a URL PostgREST
  // rejects.
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await scoped(
      supabase().from("requisitions").delete().in("id", ids.slice(i, i + 100)),
      scope
    ).select("id");
    if (error) fail("deleteRequisitionsByIds", error);
    deleted += (data ?? []).length;
  }
  bustListCache();
  return deleted;
}

export { currentFieldValue, isFieldResolved } from "./fieldHelpers";
