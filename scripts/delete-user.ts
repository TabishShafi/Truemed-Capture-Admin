// Deletes an account outright: the auth user, and with it (on delete cascade,
// migration 0012) the profile and any MFA factors. For a stuck account that
// is simpler to recreate with bootstrap-admin.ts than to repair.
//
//   npx tsx --env-file=.env.local scripts/delete-user.ts someone@example.com
import { adminClient } from "./_client";

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email || !email.includes("@")) {
    console.error("Usage: npx tsx --env-file=.env.local scripts/delete-user.ts <email>");
    process.exit(1);
  }
  const db = adminClient();
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`listUsers: ${error.message}`);
    const user = data.users.find((u) => u.email?.toLowerCase() === email);
    if (user) {
      const { error: delError } = await db.auth.admin.deleteUser(user.id);
      if (delError) throw new Error(`deleteUser: ${delError.message}`);
      console.log(`Deleted ${email} (${user.id}) — profile and MFA factors went with it.`);
      return;
    }
    if (data.users.length < 1000) break;
  }
  console.error(`No account for ${email}.`);
  process.exit(1);
}

main().catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
