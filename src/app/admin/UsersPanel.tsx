"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Send, Trash2, UserX, UserCheck, Plus, ShieldOff, Building2, Pencil } from "lucide-react";
import {
  fetchAdminUsers,
  inviteAdminUser,
  resendAdminInvite,
  revokeAdminInvite,
  setAdminUserRole,
  setAdminUserActive,
  resetAdminUserMfa,
  fetchAdminFacilities,
  fetchUserFacilities,
  setUserFacilities,
  type AdminUser,
  type AdminFacility,
  type CurrentUser,
} from "@/lib/apiClient";
import { whyCannotAct, type AppRole } from "@/lib/roles";
import { T, Spinner } from "../theme";
import { useBreakpoint } from "../useBreakpoint";
import { useDialog } from "../useDialog";
import { withViewTransition } from "../viewTransition";
import type { ConfirmRequest } from "../queue/modals";
import {
  Badge,
  Select,
  FilterPills,
  TablePanel,
  TableToolbar,
  TableColumnHeader,
  TableSkeletonRows,
  TableErrorState,
  TableEmptyState,
  tableRowLayout,
  type BadgeTone,
} from "./shared";

const ROLE_LABEL: Record<AppRole, string> = {
  super_admin: "TrueMed admin",
  facility_user: "Facility user",
};

type StatusFilter = "all" | "active" | "pending" | "deactivated";
type UserStatus = "active" | "pending" | "deactivated";

function userStatus(u: AdminUser): UserStatus {
  if (!u.active) return "deactivated";
  if (!u.acceptedAt) return "pending";
  return "active";
}

const STATUS_BADGE: Record<UserStatus, { tone: BadgeTone; label: string }> = {
  active: { tone: "success", label: "Active" },
  pending: { tone: "warning", label: "Pending invite" },
  deactivated: { tone: "neutral", label: "Deactivated" },
};

/** [Email] [Role] [Facility]? [Status] [Last seen] [Actions] — mirrors QUEUE_COLUMNS's own convention of a named, commented constant next to the table that uses it. */
const USERS_COLUMNS = "minmax(0, 1.5fr) 148px 110px 108px 260px";
const USERS_COLUMNS_WITH_FACILITY = "minmax(0, 1.4fr) 140px minmax(150px, 1fr) 110px 96px 236px";

function fmtWhen(iso: string | null): string {
  if (!iso) return "—";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `${days}d ago`;
}

export function UsersPanel({
  me,
  onToast,
  onConfirm,
}: {
  me: CurrentUser;
  onToast: (text: string, kind?: "ok" | "bad") => void;
  onConfirm: (req: ConfirmRequest) => void;
}) {
  const isPhone = useBreakpoint() === "phone";
  const showFacility = me.role === "super_admin";

  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [canAssign, setCanAssign] = useState<AppRole[]>([]);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  /** A role change that also needs a facility — see askRoleChange. */
  const [moveToFacility, setMoveToFacility] = useState<{ user: AdminUser; role: AppRole } | null>(null);
  /** The user whose facility list is being edited (migration 0054). */
  const [editFacilities, setEditFacilities] = useState<AdminUser | null>(null);

  // Sequence counter so a slow answer cannot land on top of a newer one
  // (every action here reloads). Nothing is set synchronously: the error
  // clears when the next answer arrives, not when the request goes out.
  const seq = useRef(0);
  const load = () => {
    const mine = ++seq.current;
    fetchAdminUsers()
      .then((r) => {
        if (mine !== seq.current) return;
        setUsers(r.users);
        setCanAssign(r.canAssign);
        setError(null);
        setLoaded(true);
      })
      .catch((err) => {
        if (mine !== seq.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoaded(true);
      });
  };

  useEffect(load, []);

  const counts = useMemo(() => {
    const by = (s: StatusFilter) => (s === "all" ? users.length : users.filter((u) => userStatus(u) === s).length);
    return { all: by("all"), active: by("active"), pending: by("pending"), deactivated: by("deactivated") };
  }, [users]);

  const rows = useMemo(
    () => (filter === "all" ? users : users.filter((u) => userStatus(u) === filter)),
    [users, filter]
  );

  const columns = showFacility ? USERS_COLUMNS_WITH_FACILITY : USERS_COLUMNS;

  const doAction = async (label: string, action: () => Promise<unknown>) => {
    try {
      await action();
      load();
      onToast(label);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), "bad");
    }
  };

  const askRevoke = (u: AdminUser) =>
    onConfirm({
      title: `Revoke the invitation to ${u.email}?`,
      body: "The invitation link stops working immediately and the account is removed. You can invite them again later.",
      confirmLabel: "Revoke invite",
      onConfirm: () => {
        setBusyId(u.id);
        doAction("Invitation revoked", () => revokeAdminInvite(u.id)).finally(() => setBusyId(null));
      },
    });

  const askDeactivate = (u: AdminUser) =>
    onConfirm({
      title: `Deactivate ${u.email}?`,
      body: "They are signed out and cannot sign in again. Their past work and every audit record are kept.",
      confirmLabel: "Deactivate",
      onConfirm: () => {
        setBusyId(u.id);
        doAction("Account deactivated", () => setAdminUserActive(u.id, false)).finally(() => setBusyId(null));
      },
    });

  const askResetMfa = (u: AdminUser) =>
    onConfirm({
      title: `Reset two-factor authentication for ${u.email}?`,
      body: "Their authenticator app stops working immediately. They'll be asked to set up a new one the next time they sign in.",
      confirmLabel: "Reset two-factor",
      onConfirm: () => {
        setBusyId(u.id);
        doAction("Two-factor authentication reset", () => resetAdminUserMfa(u.id)).finally(() => setBusyId(null));
      },
    });

  const askRoleChange = (u: AdminUser, role: AppRole) => {
    // A TrueMed account has no facility; moving it into a facility role needs
    // one chosen, and the server refuses the change without it. That is a
    // picker, not a yes/no, so it gets its own dialog.
    if (u.facilityId === null && role !== "super_admin") {
      setMoveToFacility({ user: u, role });
      return;
    }
    const promote = role === "super_admin";
    onConfirm({
      title: promote ? `Make ${u.email} a TrueMed administrator?` : `Make ${u.email} a facility user?`,
      body: promote
        ? "They will manage every facility: settings, users, compendiums and the audit log."
        : "They keep access to their facility's orders but can no longer administer anything.",
      confirmLabel: promote ? "Change role" : "Remove access",
      onConfirm: () => {
        setBusyId(u.id);
        doAction("Role updated", () => setAdminUserRole(u.id, role)).finally(() => setBusyId(null));
      },
    });
  };

  return (
    <div>
      <TablePanel>
        <TableToolbar>
          <FilterPills
            options={[
              { key: "all", label: "All", count: counts.all },
              { key: "active", label: "Active", count: counts.active },
              { key: "pending", label: "Pending", count: counts.pending },
              { key: "deactivated", label: "Deactivated", count: counts.deactivated },
            ]}
            value={filter}
            onChange={(f) => withViewTransition(() => setFilter(f), { soft: true })}
          />
          <div style={{ marginLeft: "auto" }}>
            <button className="tm-btn tm-btn-primary" onClick={() => setInviteOpen(true)}>
              <Plus size={14} /> Invite user
            </button>
          </div>
        </TableToolbar>

        <TableColumnHeader
          isPhone={isPhone}
          columns={columns}
          labels={showFacility ? ["Email", "Role", "Facility", "Status", "Last seen", "Actions"] : ["Email", "Role", "Status", "Last seen", "Actions"]}
        />

        {!loaded && <TableSkeletonRows />}
        {loaded && error && <TableErrorState message={error} onRetry={load} />}
        {loaded && !error && rows.length === 0 && (
          <TableEmptyState
            title={filter === "all" ? "Nobody here yet" : `No ${filter} accounts`}
            body={filter === "all" ? "Invite the first person above." : "Try a different filter."}
          />
        )}

        {loaded &&
          !error &&
          <div className="tm-stagger">{rows.map((u, i) => {
            const status = userStatus(u);
            const self = u.id === me.id;
            // The same rule the routes enforce (lib/roles.ts), so a control
            // that would 403 is disabled and says why.
            const denied = whyCannotAct(me, u) ?? undefined;
            const roleDisabled = !!denied || (status !== "active" && status !== "pending");
            const roleTitle = denied;
            const badge = STATUS_BADGE[status];

            return (
              <div
                key={u.id}
                className="tm-rise"
                style={{ ...tableRowLayout(isPhone, columns), borderTop: i ? "1px solid #F1F5F9" : undefined }}
              >
                <div style={{ fontSize: 13, fontWeight: 600, color: T.navy, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {u.email}
                </div>

                <Select
                  aria-label={`Role for ${u.email}`}
                  value={u.role}
                  disabled={roleDisabled || busyId === u.id}
                  title={roleTitle}
                  onChange={(e) => askRoleChange(u, e.target.value as AppRole)}
                  style={{ fontSize: 12, padding: "5px 26px 5px 8px" }}
                >
                  {(canAssign.includes(u.role) ? canAssign : [...canAssign, u.role]).map((r) => (
                    <option key={r} value={r}>{ROLE_LABEL[r]}</option>
                  ))}
                </Select>

                {showFacility &&
                  (u.role === "super_admin" ? (
                    <div style={{ fontSize: 12.5, color: T.midGray }}>All facilities</div>
                  ) : (
                    // The facility IS the control: click it to choose which
                    // facilities this person works in (migration 0054).
                    <button
                      type="button"
                      className="tm-facility-chip"
                      disabled={busyId === u.id || status === "deactivated"}
                      title={u.facilityCount > 1 ? `${u.facilityCount} facilities — click to change` : "Click to give access to more facilities"}
                      aria-label={`Facilities for ${u.email}: ${u.facilityName ?? "none"}${u.facilityCount > 1 ? ` and ${u.facilityCount - 1} more` : ""}`}
                      onClick={() => setEditFacilities(u)}
                    >
                      <Building2 size={13} style={{ flexShrink: 0, opacity: 0.7 }} />
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.facilityName ?? "—"}</span>
                      {u.facilityCount > 1 && <span className="tm-facility-chip-more">+{u.facilityCount - 1}</span>}
                      <Pencil size={11} className="tm-facility-chip-edit" />
                    </button>
                  ))}

                <Badge tone={badge.tone}>{badge.label}</Badge>

                <div style={{ fontSize: 12, color: T.midGray }}>{fmtWhen(u.lastSeenAt ?? u.invitedAt)}</div>

                {/* 260px column: Reset 2FA + Deactivate side by side is about 235px, and
                    at 190px they stacked and ran into the row borders. Still wraps on a
                    narrow window, with vertical padding so the wrapped buttons clear them. */}
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "8px 0" }}>
                  {status === "pending" && (
                    <>
                      <button
                        className="tm-btn tm-btn-ghost"
                        disabled={busyId === u.id || self}
                        style={{ fontSize: 11, padding: "4px 9px" }}
                        onClick={() => {
                          setBusyId(u.id);
                          doAction("Invitation re-sent", () => resendAdminInvite(u.id)).finally(() => setBusyId(null));
                        }}
                      >
                        {busyId === u.id ? <Spinner size={11} /> : <Send size={12} />}
                        Resend
                      </button>
                      <button
                        className="tm-btn tm-btn-danger"
                        disabled={busyId === u.id || self}
                        style={{ fontSize: 11, padding: "4px 9px" }}
                        onClick={() => askRevoke(u)}
                      >
                        <Trash2 size={12} /> Revoke
                      </button>
                    </>
                  )}
                  {/* Every active account, enrolled or not: a cancelled enrollment leaves a
                      half-made factor behind that the profile's flag knows nothing about. */}
                  {status === "active" && (
                    <button
                      className="tm-btn tm-btn-ghost"
                      disabled={busyId === u.id || !!denied}
                      title={self ? "Use the recovery-email flow to reset your own two-factor authentication." : denied ? denied : u.mfaEnrolled ? "For someone who lost their authenticator and can't use the recovery email." : "Clears a half-finished enrollment so the next sign-in shows a fresh QR code."}
                      style={{ fontSize: 11, padding: "4px 9px" }}
                      onClick={() => askResetMfa(u)}
                    >
                      <ShieldOff size={12} /> Reset 2FA
                    </button>
                  )}
                  {status === "active" && (
                    <button
                      className="tm-btn tm-btn-danger"
                      disabled={busyId === u.id || !!denied}
                      title={self ? "You cannot deactivate your own account." : denied}
                      style={{ fontSize: 11, padding: "4px 9px" }}
                      onClick={() => askDeactivate(u)}
                    >
                      <UserX size={12} /> Deactivate
                    </button>
                  )}
                  {status === "deactivated" && (
                    <button
                      className="tm-btn tm-btn-ghost"
                      disabled={busyId === u.id || !!denied}
                      title={denied}
                      style={{ fontSize: 11, padding: "4px 9px" }}
                      onClick={() => {
                        setBusyId(u.id);
                        doAction("Account reactivated", () => setAdminUserActive(u.id, true)).finally(() => setBusyId(null));
                      }}
                    >
                      {busyId === u.id ? <Spinner size={11} /> : <UserCheck size={12} />}
                      Reactivate
                    </button>
                  )}
                </div>
              </div>
            );
          })}</div>}
      </TablePanel>

      {inviteOpen && (
        <InviteModal
          me={me}
          canAssign={canAssign}
          onClose={() => setInviteOpen(false)}
          onInvited={() => {
            setInviteOpen(false);
            load();
            onToast("Invitation sent");
          }}
        />
      )}

      {editFacilities && (
        <UserFacilitiesModal
          user={editFacilities}
          onClose={() => setEditFacilities(null)}
          onSave={(ids) => {
            const user = editFacilities;
            setEditFacilities(null);
            setBusyId(user.id);
            doAction("Facilities updated", () => setUserFacilities(user.id, ids)).finally(() => setBusyId(null));
          }}
        />
      )}

      {moveToFacility && (
        <MoveToFacilityModal
          user={moveToFacility.user}
          role={moveToFacility.role}
          onClose={() => setMoveToFacility(null)}
          onConfirm={(facilityId) => {
            const { user, role } = moveToFacility;
            setMoveToFacility(null);
            setBusyId(user.id);
            doAction("Role updated", () => setAdminUserRole(user.id, role, facilityId)).finally(() => setBusyId(null));
          }}
        />
      )}
    </div>
  );
}

/** The active facilities, for the two dialogs below that need one picked. */
function useActiveFacilities(enabled: boolean) {
  const [facilities, setFacilities] = useState<AdminFacility[]>([]);
  useEffect(() => {
    if (!enabled) return;
    fetchAdminFacilities()
      .then((r) => setFacilities(r.facilities.filter((f) => f.active)))
      .catch(() => {
        // The select stays empty and the submit stays disabled; the error
        // surfaces when the action itself is attempted.
      });
  }, [enabled]);
  return facilities;
}

/**
 * "Which facility?" for a role change that moves a TrueMed account into one.
 * Not the shared ConfirmModal: that asks yes/no, and this needs an answer
 * the confirm button cannot be armed without.
 */
function MoveToFacilityModal({
  user,
  role,
  onClose,
  onConfirm,
}: {
  user: AdminUser;
  role: AppRole;
  onClose: () => void;
  onConfirm: (facilityId: string) => void;
}) {
  const [facilityId, setFacilityId] = useState("");
  const facilities = useActiveFacilities(true);
  const titleId = useId();
  const { ref: dialogRef, props: dialogProps } = useDialog<HTMLFormElement>({ onClose, labelledBy: titleId });

  return (
    <div data-tm-modal className="tm-modal-backdrop" onClick={onClose} style={{ zIndex: 70 }}>
      <form
        ref={dialogRef}
        {...dialogProps}
        className="tm-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); if (facilityId) onConfirm(facilityId); }}
        style={{ maxWidth: 420 }}
      >
        <div id={titleId} style={{ fontWeight: 800, fontSize: 16, color: T.navy }}>Move {user.email} into a facility?</div>
        <div style={{ fontSize: 13, color: T.midGray, lineHeight: 1.5 }}>
          A {ROLE_LABEL[role].toLowerCase()} works within one facility. They lose the TrueMed-wide view and see only this facility&rsquo;s queue and people from now on.
        </div>

        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>FACILITY</label>
        <Select value={facilityId} onChange={(e) => setFacilityId(e.target.value)} required autoFocus>
          <option value="" disabled>Choose a facility…</option>
          {facilities.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </Select>

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
          <button type="button" className="tm-btn tm-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="tm-btn tm-btn-primary" disabled={!facilityId}>Change role</button>
        </div>
      </form>
    </div>
  );
}

/**
 * Which facilities a user may work in. One ticked = the single-facility
 * account it always was; more = a picker after sign-in and a Switch link in
 * the sidebar. Their current facility is ticked from the start.
 */
function UserFacilitiesModal({ user, onClose, onSave }: { user: AdminUser; onClose: () => void; onSave: (facilityIds: string[]) => void }) {
  const facilities = useActiveFacilities(true);
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const titleId = useId();
  const { ref: dialogRef, props: dialogProps } = useDialog<HTMLFormElement>({ onClose, labelledBy: titleId });

  useEffect(() => {
    fetchUserFacilities(user.id)
      .then((r) => setTicked(new Set(r.facilityIds)))
      .catch((e) => setLoadError(e instanceof Error ? e.message : String(e)));
  }, [user.id]);

  const toggle = (id: string) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div data-tm-modal className="tm-modal-backdrop" onClick={onClose} style={{ zIndex: 70 }}>
      <form
        ref={dialogRef}
        {...dialogProps}
        className="tm-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => { e.preventDefault(); if (ticked?.size) onSave([...ticked]); }}
        style={{ maxWidth: 440 }}
      >
        <div id={titleId} style={{ fontWeight: 800, fontSize: 16, color: T.navy }}>Facilities for {user.email}</div>
        <div style={{ fontSize: 13, color: T.midGray, lineHeight: 1.5 }}>
          With more than one ticked, they choose a facility after signing in and can switch from the sidebar. They only ever see one facility&rsquo;s orders at a time.
        </div>

        {loadError && <div role="alert" style={{ fontSize: 12.5, color: "#B91C1C" }}>{loadError}</div>}
        {!ticked && !loadError && <Spinner size={14} />}
        {ticked && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 320, overflow: "auto" }}>
            {facilities.map((f) => (
              <label key={f.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: T.navy, cursor: "pointer" }}>
                <input type="checkbox" checked={ticked.has(f.id)} onChange={() => toggle(f.id)} />
                {f.name}
                {f.id === user.facilityId && <span style={{ fontSize: 11, color: T.midGray }}>(current)</span>}
              </label>
            ))}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
          <button type="button" className="tm-btn tm-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="tm-btn tm-btn-primary" disabled={!ticked?.size}>Save</button>
        </div>
      </form>
    </div>
  );
}

function InviteModal({
  me,
  canAssign,
  onClose,
  onInvited,
}: {
  me: CurrentUser;
  canAssign: AppRole[];
  onClose: () => void;
  onInvited: () => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AppRole>(canAssign.includes("facility_user") ? "facility_user" : canAssign[0] ?? "facility_user");
  const [facilityId, setFacilityId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);

  const needsFacilityPicker = me.role === "super_admin" && role !== "super_admin";
  const facilities = useActiveFacilities(needsFacilityPicker);
  const titleId = useId();
  const { ref: dialogRef, props: dialogProps } = useDialog<HTMLFormElement>({ onClose, labelledBy: titleId });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await inviteAdminUser({ email: trimmed, role, facilityId: needsFacilityPicker ? facilityId : undefined });
      onInvited();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: "100%", boxSizing: "border-box", border: "1.5px solid #CBD5E1", background: "#fff", color: T.navy,
    colorScheme: "light", borderRadius: 10, padding: "8px 10px", fontSize: 13.5, fontFamily: "inherit", marginBottom: 14,
  };

  return (
    <div data-tm-modal className="tm-modal-backdrop" onClick={onClose} style={{ zIndex: 70 }}>
      <form ref={dialogRef} {...dialogProps} className="tm-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit} style={{ maxWidth: 420 }}>
        <div id={titleId} style={{ fontWeight: 800, fontSize: 16, color: T.navy }}>Invite a user</div>

        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>EMAIL</label>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
          required
          autoComplete="off"
          style={inputStyle}
        />

        <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>ROLE</label>
        <Select value={role} onChange={(e) => setRole(e.target.value as AppRole)}>
          {canAssign.map((r) => (
            <option key={r} value={r}>{ROLE_LABEL[r]}</option>
          ))}
        </Select>

        {needsFacilityPicker && (
          <>
            <label style={{ display: "block", fontSize: 11.5, fontWeight: 700, color: T.midGray, marginBottom: 4 }}>FACILITY</label>
            <Select value={facilityId} onChange={(e) => setFacilityId(e.target.value)} required>
              <option value="" disabled>Choose a facility…</option>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </Select>
          </>
        )}

        {error && (
          <div style={{ background: T.dangerBg, border: "1px solid #FECACA", color: T.dangerFg, borderRadius: 10, padding: "7px 10px", fontSize: 12, marginBottom: 14 }}>
            {error}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" className="tm-btn tm-btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="tm-btn tm-btn-primary" disabled={busy || (needsFacilityPicker && !facilityId)}>
            {busy ? "Sending…" : "Send invitation"}
          </button>
        </div>
      </form>
    </div>
  );
}
