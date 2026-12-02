// Runs every self-check under scripts/check-*.ts in one process.
//
//   npm test        (= npx tsx --conditions=react-server scripts/run-checks.ts)
//
// Each check is a plain script of assertions that prints "<name>: OK" or
// throws, so this is just an ordered list of imports — no test runner, no new
// dependency. `react-server` resolves the `server-only` guard in the modules
// some checks import to its no-op build. Not included: check-supabase.ts,
// which needs live credentials and is the deploy pre-flight, run on its own.
//
// Run in sequence rather than imported statically, so one failure names the
// check it came from and the ones before it have already reported.

const CHECKS = [
  "check-admin-roles",
  "check-audit",
  "check-audit-cursor",
  "check-compendium",
  "check-icd10",
  "check-date-time",
  "check-scan-pages",
  "check-swr-cache",
  "check-login-throttle",
  "check-usage",
];

async function main() {
  for (const name of CHECKS) {
    try {
      await import(`./${name}.ts`);
    } catch (err) {
      console.error(`\n${name}: FAILED`);
      console.error(err);
      process.exit(1);
    }
  }
  console.log(`\n${CHECKS.length} check(s) passed.`);
}

main();
