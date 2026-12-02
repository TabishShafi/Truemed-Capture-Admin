// Setup check: is this environment actually wired to Supabase?
//
//   npx tsx --env-file=.env.local scripts/check-supabase.ts
//
// Verifies the credentials, both migrations, and the storage buckets in one
// pass, so a misconfiguration surfaces here rather than as a confusing failure
// three steps into an upload. Read-only: it writes nothing.

import { adminClient } from "./_client";

const TABLES = [
  "requisitions",
  "requisition_fields",
  "field_resolutions",
  "requisition_queue",
  // Tenancy, from 0011-0013.
  "facilities",
  "profiles",
  "facility_counters",
];
const BUCKETS = ["requisition-uploads", "page-renders", "raw-responses"];

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("FAIL  SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set.");
    console.error("      Run with: npx tsx --env-file=.env.local scripts/check-supabase.ts");
    process.exit(1);
  }
  console.log(`Project: ${url}\n`);

  const db = adminClient();
  let failures = 0;
  const fail = (msg: string) => {
    console.log(`FAIL  ${msg}`);
    failures++;
  };

  for (const table of TABLES) {
    const { count, error } = await db.from(table).select("*", { count: "exact", head: true });
    if (error) fail(`${table} — ${error.message}`);
    else console.log(`OK    ${table.padEnd(20)} ${count} row(s)`);
  }

  const { data: buckets, error: bucketError } = await db.storage.listBuckets();
  if (bucketError) {
    fail(`listing buckets — ${bucketError.message}`);
  } else {
    for (const name of BUCKETS) {
      const bucket = buckets.find((b) => b.name === name);
      if (!bucket) fail(`bucket ${name} missing — run supabase/migrations/0002_storage.sql`);
      // A public bucket would serve patient documents to anyone with the URL.
      else if (bucket.public) fail(`bucket ${name} is PUBLIC — it must be private`);
      else console.log(`OK    bucket ${name.padEnd(14)} private`);
    }
  }

  // Called with an id that matches nothing, so it touches no data.
  //
  // The assertion is INVERTED from what it used to be: since 0017 the function
  // REFUSES a requisition it cannot find or that is not the caller's facility,
  // and that refusal is the guard keeping one facility's field list off
  // another's record. A plain success here would mean the pre-tenancy
  // two-argument version is still installed.
  const { error: rpcError } = await db.rpc("replace_requisition_fields", {
    p_requisition_id: "00000000-0000-0000-0000-000000000000",
    p_fields: [],
    p_facility_id: null,
  });
  if (!rpcError) {
    fail(
      "rpc replace_requisition_fields accepted an unknown requisition — " +
        "the 0017 facility guard is missing"
    );
  } else if (!/is not writable here/.test(rpcError.message)) {
    fail(`rpc replace_requisition_fields — ${rpcError.message}`);
  } else {
    console.log("OK    rpc replace_requisition_fields (facility guard present)");
  }

  // The single setting that decides whether this deployment is multi-tenant at
  // all. A view without security_invoker runs as its OWNER, so row level
  // security on requisitions never applies to it and every queue poll returns
  // every facility — while single-facility testing looks perfect and every
  // direct-table check above still passes.
  const { data: invoker, error: invokerError } = await db.rpc("queue_is_security_invoker");
  if (invokerError) {
    fail(`queue_is_security_invoker — ${invokerError.message} (run supabase/migrations/0015)`);
  } else if (invoker !== true) {
    fail(
      "requisition_queue is NOT security_invoker — the queue serves EVERY facility to " +
        "every user. Re-run 0015, and check nothing has recreated the view without it."
    );
  } else {
    console.log("OK    requisition_queue security_invoker");
  }

  // Per-migration column checks.
  //
  // Table existence alone stopped being enough once migrations started ADDING
  // to tables that already existed: 0005 adds two columns and rebuilds the
  // queue view, and every check above passes without it. Skipping it surfaces
  // instead as "column requisition_fields.flag_reason does not exist" on the first
  // page load, which says what broke but not that a migration was missed.
  const COLUMNS: Array<{ table: string; column: string; migration: string }> = [
    { table: "requisition_fields", column: "highlight", migration: "0003_highlights.sql" },
    { table: "requisitions", column: "mark_audit", migration: "0003_highlights.sql" },
    { table: "access_log", column: "action", migration: "0004_access_log.sql" },
    { table: "requisition_fields", column: "flag_reason", migration: "0005_pipeline.sql" },
    { table: "requisitions", column: "document_confidence", migration: "0010_document_confidence.sql" },
    // Tenancy.
    { table: "facilities", column: "code", migration: "0011_facilities.sql" },
    { table: "profiles", column: "role", migration: "0012_profiles.sql" },
    { table: "profiles", column: "last_seen_at", migration: "0012_profiles.sql" },
    { table: "requisitions", column: "facility_id", migration: "0013_requisition_facility.sql" },
    // The view is rebuilt in 0015; without facility_id there it cannot be
    // scoped or cached per facility.
    { table: "requisition_queue", column: "facility_id", migration: "0015_queue_view_security_invoker.sql" },
    { table: "access_log", column: "target_user_id", migration: "0016_access_log_admin_actions.sql" },
    { table: "profiles", column: "email", migration: "0019_profiles_email.sql" },
    { table: "profiles", column: "mfa_enrolled", migration: "0023_mfa.sql" },
    { table: "profiles", column: "review_columns", migration: "0028_profiles_review_columns.sql" },
    { table: "requisition_queue", column: "submission_outcome", migration: "0029_queue_submission_outcome.sql" },
    { table: "facilities", column: "active", migration: "0030_facility_active.sql" },
    // Durability: the stale-processing sweep and the retry gate read this.
    { table: "requisitions", column: "processing_started_at", migration: "0033_processing_started_at.sql" },
    { table: "facilities", column: "accession_pattern", migration: "0035_facility_accession_deep.sql" },
    { table: "facilities", column: "allow_deep_extract", migration: "0035_facility_accession_deep.sql" },
    { table: "requisitions", column: "deep_extract", migration: "0035_facility_accession_deep.sql" },
  ];

  for (const { table, column, migration } of COLUMNS) {
    // Selecting one named column is the cheapest way to ask PostgREST whether
    // it knows about it; head:true means no rows come back.
    const { error } = await db.from(table).select(column, { head: true }).limit(1);
    if (error) fail(`${table}.${column} missing — run supabase/migrations/${migration}`);
    else console.log(`OK    ${`${table}.${column}`.padEnd(34)} present`);
  }

  // Columns a migration REMOVED: present means the migration was skipped.
  const DROPPED: Array<{ table: string; column: string; migration: string }> = [
    { table: "requisitions", column: "pipeline", migration: "0039_single_pipeline.sql" },
    { table: "requisition_queue", column: "pipeline", migration: "0039_single_pipeline.sql" },
  ];

  for (const { table, column, migration } of DROPPED) {
    const { error } = await db.from(table).select(column, { head: true }).limit(1);
    if (error) console.log(`OK    ${`${table}.${column}`.padEnd(34)} absent`);
    else fail(`${table}.${column} still present — run supabase/migrations/${migration}`);
  }

  console.log(failures === 0 ? "\nEverything checks out." : `\n${failures} problem(s) above.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
