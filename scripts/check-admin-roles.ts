// Self-check for the role rules in lib/roles.ts: two roles, TrueMed staff
// administer everything, facility users administer nothing.
// Run: npx tsx --conditions=react-server scripts/check-admin-roles.ts

import assert from "node:assert";
import { canAssignRole, isLastActiveSuperAdmin, isAppRole, scopeFacility, whyCannotAct, PEER_ADMIN_DENIED, type ActorLike } from "../src/lib/roles";

const F1 = "facility-1";
const F2 = "facility-2";
const sup: ActorLike = { id: "s1", role: "super_admin", facilityId: null };
const user: ActorLike = { id: "u1", role: "facility_user", facilityId: F1 };
const colleague = { id: "u2", role: "facility_user" as const, facilityId: F1 };
const outsider = { id: "u3", role: "facility_user" as const, facilityId: F2 };

assert.ok(canAssignRole("super_admin", "super_admin"), "TrueMed staff can appoint TrueMed staff");
assert.ok(canAssignRole("super_admin", "facility_user"));
assert.ok(!canAssignRole("facility_user", "facility_user"), "a facility user assigns nothing at all");
assert.ok(!canAssignRole("facility_user", "super_admin"));

assert.ok(whyCannotAct(sup, sup), "self-modification blocked for a super admin");
assert.ok(whyCannotAct(user, colleague), "a facility user has no administrative powers");
assert.ok(whyCannotAct(user, sup));
assert.strictEqual(whyCannotAct(sup, outsider), null, "a super admin crosses facilities by design");
assert.strictEqual(whyCannotAct(sup, colleague), null);
const peer = { id: "s2", role: "super_admin" as const, facilityId: null };
assert.strictEqual(whyCannotAct(sup, { ...peer, acceptedAt: "2026-01-01" }), PEER_ADMIN_DENIED, "one administrator cannot change another");
assert.strictEqual(whyCannotAct(sup, peer), PEER_ADMIN_DENIED, "an unknown invite state counts as accepted");
assert.strictEqual(whyCannotAct(sup, { ...peer, acceptedAt: null }), null, "a pending administrator invite can still be resent or revoked");

assert.deepStrictEqual(scopeFacility(user, null), { ok: true, facilityId: F1 }, "a facility user with no facility named is pinned to their own");
const denied = scopeFacility(user, F2);
assert.strictEqual(denied.ok === false && denied.status, 404, "a cross-facility request 404s — a 403 would confirm the facility exists");
const unnamed = scopeFacility(sup, null);
assert.strictEqual(unnamed.ok === false && unnamed.status, 400, "a super admin must name the facility");
const detached = scopeFacility({ id: "x", role: "facility_user", facilityId: null }, null);
assert.strictEqual(detached.ok === false && detached.status, 403);

const oneActiveSuper = [
  { id: "s1", role: "super_admin" as const, active: true },
  { id: "s2", role: "super_admin" as const, active: false },
  { id: "u1", role: "facility_user" as const, active: true },
];
assert.ok(isLastActiveSuperAdmin("s1", oneActiveSuper), "a deactivated super admin is not a spare");
assert.ok(!isLastActiveSuperAdmin("s1", [...oneActiveSuper, { id: "s3", role: "super_admin", active: true }]));
assert.ok(!isLastActiveSuperAdmin("u1", oneActiveSuper));

assert.ok(isAppRole("facility_user"));
assert.ok(!isAppRole("reviewer"), "the retired role name must not parse");
assert.ok(!isAppRole("facility_admin"), "the retired role name must not parse");
assert.ok(!isAppRole(""));
assert.ok(!isAppRole(undefined));

console.log("check-admin-roles: ok");
