// Bootstraps the very first account in a facility-based deployment: the
// chicken-and-egg problem the admin panel cannot solve for itself.
//
//   npx tsx --env-file=.env.local scripts/bootstrap-admin.ts tabish@truemedlis.com \
//     --facility-name "TrueMed Internal" --facility-code TMDEV
//
//   npx tsx --env-file=.env.local scripts/bootstrap-admin.ts tabish@truemedlis.com \
//     --facility-id <existing-facility-uuid> --role facility_user
//
//   npx tsx --env-file=.env.local scripts/bootstrap-admin.ts --list
//
// Every account after this one should come from the admin panel's Invite
// button, which stamps app_metadata-free authority correctly and sends a real
// email. This script exists ONLY because nobody can click that button until a
// facility_user or super_admin already exists to sign in and press it.
//
// Superseded here, not deleted: create-user.ts still creates a valid
// auth.users row, but a row with no matching profiles row is now an account
// that cannot do anything — lib/auth.ts's loadProfile() refuses it outright
// (see "no_profile" in currentSession's AuthResult). This script does both
// halves in one step.

import { randomBytes } from "crypto";
import { adminClient } from "./_client";

const args = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);
const valueOf = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

function generatePassword(): string {
  // Same alphabet as create-user.ts: excludes characters people mistake for
  // each other when reading a password off a screen (O/0, l/1/I).
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = randomBytes(20);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function isEmail(value: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

function usage(): never {
  console.error("Usage:");
  console.error("  npx tsx --env-file=.env.local scripts/bootstrap-admin.ts <email> \\");
  console.error('    --facility-name "Name" --facility-code CODE [--role super_admin|facility_user] [--password \'...\']');
  console.error("  npx tsx --env-file=.env.local scripts/bootstrap-admin.ts <email> --facility-id <uuid> --role facility_user");
  console.error("  npx tsx --env-file=.env.local scripts/bootstrap-admin.ts --list");
  process.exit(1);
}

async function main() {
  const db = adminClient();

  if (has("--list")) {
    const { data, error } = await db
      .from("profiles")
      .select("email, role, active, accepted_at, invited_at, facility:facilities!facility_id(name, code)")
      .order("invited_at", { ascending: false });
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) {
      console.log("No profiles exist. Nobody can do anything until you bootstrap one.");
      return;
    }
    console.log(`${data.length} profile(s):\n`);
    for (const p of data as unknown as Array<{
      email: string;
      role: string;
      active: boolean;
      accepted_at: string | null;
      facility: { name: string; code: string } | { name: string; code: string }[] | null;
    }>) {
      const facility = Array.isArray(p.facility) ? p.facility[0] : p.facility;
      const status = !p.active ? "deactivated" : !p.accepted_at ? "pending invite" : "active";
      console.log(
        `  ${p.email.padEnd(36)}  ${p.role.padEnd(15)}  ${status.padEnd(14)}  ${facility ? `${facility.name} (${facility.code})` : "— (super_admin)"}`
      );
    }
    return;
  }

  const email = args.find((a) => !a.startsWith("--") && isEmail(a))?.trim().toLowerCase();
  if (!email) usage();

  const role = valueOf("--role") ?? "super_admin";
  if (role !== "super_admin" && role !== "facility_user") {
    console.error(`Unknown role "${role}" — must be super_admin or facility_user.`);
    process.exit(1);
  }

  let facilityId = valueOf("--facility-id") ?? null;
  const facilityName = valueOf("--facility-name");
  const facilityCode = valueOf("--facility-code");

  if (!facilityId && facilityName && facilityCode) {
    const { data: existing } = await db.from("facilities").select("id").eq("code", facilityCode.toUpperCase()).maybeSingle();
    if (existing) {
      facilityId = (existing as { id: string }).id;
      console.log(`Using existing facility ${facilityCode.toUpperCase()}.`);
    } else {
      const { data: created, error } = await db
        .from("facilities")
        .insert({ name: facilityName, code: facilityCode.toUpperCase() })
        .select("id")
        .single();
      if (error) throw new Error(`creating facility: ${error.message}`);
      facilityId = (created as { id: string }).id;
      console.log(`Created facility "${facilityName}" (${facilityCode.toUpperCase()}).`);
    }
  }

  // profiles_facility_required (migration 0012): every role but super_admin
  // needs one. Checked here too so the failure names the actual problem
  // instead of a bare Postgres constraint violation.
  if (role === "facility_user" && !facilityId) {
    console.error("facility_user needs a facility — pass --facility-id, or --facility-name and --facility-code together.");
    process.exit(1);
  }

  // Only ever generated for a BRAND NEW account. An existing account's
  // password is left alone unless --password is passed explicitly — the same
  // rule create-user.ts enforces with its --reset flag. The bug this replaced
  // called updateUserById({ password }) unconditionally whenever the account
  // already existed, silently overwriting a real password with a random one
  // that was then only PRINTED if --password had been given — so running this
  // against an existing account with no --password locked it out with no
  // visible new password to sign back in with.
  const explicitPassword = valueOf("--password");

  const { data: existingUsers, error: listError } = await db.auth.admin.listUsers();
  if (listError) throw new Error(listError.message);
  const already = existingUsers.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());

  let userId: string;
  let password: string | null = null;
  if (already) {
    userId = already.id;
    if (explicitPassword) {
      const { error } = await db.auth.admin.updateUserById(already.id, { password: explicitPassword });
      if (error) throw new Error(error.message);
      password = explicitPassword;
      console.log(`${email} already had an account — password changed, since --password was given.`);
    } else {
      console.log(`${email} already had an account — password left unchanged.`);
    }
  } else {
    password = explicitPassword ?? generatePassword();
    const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw new Error(error.message);
    userId = data.user.id;
  }

  // accepted_at is stamped NOW, deliberately — this account is being handed
  // its password directly by whoever runs this script, not emailed a link, so
  // there is no invite to accept. Without this it would land in the
  // "set a password" gate (mustSetPassword) with nothing to set a password
  // FROM — see requireUserPendingPassword in lib/auth.ts.
  const { error: profileError } = await db.from("profiles").upsert(
    {
      id: userId,
      email,
      role,
      facility_id: facilityId,
      active: true,
      accepted_at: new Date().toISOString(),
    },
    { onConflict: "id" }
  );
  if (profileError) throw new Error(`creating profile: ${profileError.message}`);

  console.log(`\n  ${already ? "Profile bootstrapped for existing account" : "Account and profile created"}\n`);
  console.log(`  Email      ${email}`);
  console.log(`  Role       ${role}`);
  console.log(`  Facility   ${facilityId ?? "(none — spans all facilities)"}`);
  if (password) {
    console.log(`  Password   ${password}\n`);
    console.log("  Shown once — Supabase stores only a hash, so this cannot be recovered.");
    console.log("  Send it over something other than the channel they'll sign in from.\n");
  } else {
    console.log("  Password   (unchanged)\n");
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
