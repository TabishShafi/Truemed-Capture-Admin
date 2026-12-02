// Which facilities a user may work in (migration 0054), and switching between
// them. SERVER ONLY, service role: every function here takes a user id the
// caller has already verified, never one from a request body.
//
// profiles.facility_id is the ACTIVE facility — the one every RLS policy reads.
// user_facilities lists where else it may point. The active one always counts
// as allowed, so a user invited before 0054 (or by createInvite, which sets
// only facility_id) needs no row to keep working.
import "server-only";
import { supabase } from "./supabase";
import { invalidateSession } from "./auth";

export interface FacilityChoice {
  id: string;
  name: string;
}

/** Active facilities this user may switch to, the current one included, by name. */
export async function allowedFacilities(userId: string, currentFacilityId: string | null): Promise<FacilityChoice[]> {
  const { data, error } = await supabase().from("user_facilities").select("facility_id").eq("user_id", userId);
  if (error) throw new Error(`allowedFacilities: ${error.message}`);
  const ids = new Set((data ?? []).map((r) => r.facility_id as string));
  if (currentFacilityId) ids.add(currentFacilityId);
  if (ids.size === 0) return [];
  const { data: rows, error: fError } = await supabase()
    .from("facilities")
    .select("id, name")
    .in("id", [...ids])
    .eq("active", true)
    .order("name");
  if (fError) throw new Error(`allowedFacilities: ${fError.message}`);
  return (rows ?? []) as FacilityChoice[];
}

/**
 * Points the user's session at another of their facilities. Refuses a
 * facility not on their list (or inactive) — the one check standing between a
 * crafted request and another tenant's patients.
 */
export async function switchFacility(userId: string, currentFacilityId: string | null, facilityId: string): Promise<boolean> {
  const allowed = await allowedFacilities(userId, currentFacilityId);
  if (!allowed.some((f) => f.id === facilityId)) return false;
  const { error } = await supabase().from("profiles").update({ facility_id: facilityId }).eq("id", userId);
  if (error) throw new Error(`switchFacility: ${error.message}`);
  invalidateSession(userId);
  return true;
}

/** The facility ids on a user's list (admin view), the active one included. */
export async function userFacilityIds(userId: string, currentFacilityId: string | null): Promise<string[]> {
  const { data, error } = await supabase().from("user_facilities").select("facility_id").eq("user_id", userId);
  if (error) throw new Error(`userFacilityIds: ${error.message}`);
  const ids = new Set((data ?? []).map((r) => r.facility_id as string));
  if (currentFacilityId) ids.add(currentFacilityId);
  return [...ids];
}

/**
 * Replaces a user's list. If their active facility is no longer on it, the
 * session moves to the first one left — never left pointing somewhere it may
 * no longer go.
 */
export async function setUserFacilities(userId: string, currentFacilityId: string | null, facilityIds: string[]): Promise<void> {
  const ids = [...new Set(facilityIds)];
  if (ids.length === 0) throw new Error("setUserFacilities: at least one facility is required");
  const db = supabase();
  const { error: delError } = await db.from("user_facilities").delete().eq("user_id", userId).not("facility_id", "in", `(${ids.join(",")})`);
  if (delError) throw new Error(`setUserFacilities: ${delError.message}`);
  const { error: insError } = await db
    .from("user_facilities")
    .upsert(ids.map((facility_id) => ({ user_id: userId, facility_id })), { onConflict: "user_id,facility_id", ignoreDuplicates: true });
  if (insError) throw new Error(`setUserFacilities: ${insError.message}`);
  if (!currentFacilityId || !ids.includes(currentFacilityId)) {
    const { error } = await db.from("profiles").update({ facility_id: ids[0] }).eq("id", userId);
    if (error) throw new Error(`setUserFacilities: ${error.message}`);
  }
  invalidateSession(userId);
}
