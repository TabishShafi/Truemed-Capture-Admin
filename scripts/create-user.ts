// Creates a sign-in account. Was the ONLY way an account came into existence,
// before facilities and roles — it still fully creates and manages an
// auth.users row, but it does NOT create the matching `profiles` row that
// role/facility support now requires. An account created here alone cannot
// sign in to anything: lib/auth.ts's loadProfile() refuses any session with
// no profile ("no_profile"). For a NEW account, use scripts/bootstrap-admin.ts
// instead, which does both halves. --list/--reset/--delete here are still
// fine as they were — they act on the auth.users row only, which is exactly
// what those three operations touch.
//
//   npx tsx --env-file=.env.local scripts/create-user.ts someone@truemedlis.com
//   npx tsx --env-file=.env.local scripts/create-user.ts someone@truemedlis.com --password 'Chosen-Password'
//   npx tsx --env-file=.env.local scripts/create-user.ts --list
//   npx tsx --env-file=.env.local scripts/create-user.ts --reset someone@truemedlis.com
//   npx tsx --env-file=.env.local scripts/create-user.ts --delete someone@truemedlis.com
//
// There is no sign-up route in the application, by design: a self-service
// registration form on a system holding patient data lets anyone who reaches
// the page grant themselves access to it. Accounts are issued deliberately, by
// someone with the service-role key, and that is the whole gate.
//
// The generated password is printed ONCE and never stored anywhere by this
// script. Supabase keeps only a hash, so nobody — including you — can recover
// it later; --reset issues a new one.

import { randomBytes } from "crypto";
import { adminClient } from "./_client";

const args = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);
const valueOf = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

/**
 * A password worth issuing: long, random, and typable.
 *
 * 20 characters from a 58-symbol alphabet is ~117 bits — far beyond anything
 * guessable — while the alphabet excludes the characters people mistake for
 * each other when reading a password off a screen (O/0, l/1/I), because these
 * get typed by hand at least once.
 */
function generatePassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = randomBytes(20);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function isEmail(value: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

async function main() {
  const db = adminClient();

  // ---- list ----------------------------------------------------------------
  if (has("--list")) {
    const { data, error } = await db.auth.admin.listUsers();
    if (error) throw new Error(error.message);
    if (data.users.length === 0) {
      console.log("No accounts exist. Nobody can sign in until you create one.");
      return;
    }
    console.log(`${data.users.length} account(s):\n`);
    for (const u of data.users) {
      const last = u.last_sign_in_at ? new Date(u.last_sign_in_at).toISOString().slice(0, 16).replace("T", " ") : "never";
      console.log(`  ${(u.email ?? "(no email)").padEnd(36)}  last sign-in: ${last}`);
    }
    return;
  }

  // ---- delete --------------------------------------------------------------
  if (has("--delete")) {
    const email = valueOf("--delete");
    if (!email) throw new Error("Usage: --delete <email>");
    const { data, error } = await db.auth.admin.listUsers();
    if (error) throw new Error(error.message);
    const user = data.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (!user) {
      console.log(`No account for ${email}.`);
      return;
    }
    const { error: delError } = await db.auth.admin.deleteUser(user.id);
    if (delError) throw new Error(delError.message);
    console.log(`Deleted ${email}. They can no longer sign in.`);
    return;
  }

  // ---- create / reset ------------------------------------------------------
  const reset = has("--reset");
  const email = (reset ? valueOf("--reset") : args.find((a) => !a.startsWith("--") && isEmail(a)))?.trim().toLowerCase();

  if (!email || !isEmail(email)) {
    console.error("Usage:");
    console.error("  npx tsx --env-file=.env.local scripts/create-user.ts <email> [--password '...']");
    console.error("  npx tsx --env-file=.env.local scripts/create-user.ts --reset <email>");
    console.error("  npx tsx --env-file=.env.local scripts/create-user.ts --delete <email>");
    console.error("  npx tsx --env-file=.env.local scripts/create-user.ts --list");
    process.exit(1);
  }

  const password = valueOf("--password") ?? generatePassword();

  const { data: existing, error: listError } = await db.auth.admin.listUsers();
  if (listError) throw new Error(listError.message);
  const already = existing.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());

  if (already && !reset) {
    console.error(`${email} already has an account. Use --reset to issue a new password.`);
    process.exit(1);
  }

  if (already) {
    const { error } = await db.auth.admin.updateUserById(already.id, { password });
    if (error) throw new Error(error.message);
  } else {
    const { error } = await db.auth.admin.createUser({
      email,
      password,
      // Confirmed on creation: there is no mail flow here, and an unconfirmed
      // account simply couldn't sign in.
      email_confirm: true,
    });
    if (error) throw new Error(error.message);
    console.warn(
      "\n  ⚠ This account has no profile (no role, no facility) and cannot sign in " +
        "to anything until one exists.\n  Run: npx tsx --env-file=.env.local scripts/bootstrap-admin.ts " +
        `${email} --facility-id <uuid>  (or use the admin panel's Invite button instead).\n`
    );
  }

  console.log(`\n  ${already ? "Password reset" : "Account created"}\n`);
  console.log(`  Email     ${email}`);
  console.log(`  Password  ${password}\n`);
  console.log("  Shown once — Supabase stores only a hash, so this cannot be recovered.");
  console.log("  Send it over something other than the channel they'll sign in from,");
  console.log("  and re-run with --reset if it goes astray.\n");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
