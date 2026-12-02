import { requireUser } from "@/lib/auth";
import { cleanProps, isUiEvent, type UiEventProps } from "@/lib/auditEvents";
import { clientIp, insertAccessRows } from "@/lib/accessLog";
import { requisitionLabelsFor } from "@/lib/auditLog";

/** Per request; the tracker flushes every few seconds, so a real batch is far smaller. */
const MAX_EVENTS = 50;
/** A client clock within this of the server's is trusted for ordering; otherwise the server's time is used. */
const CLOCK_SLACK_MS = 2 * 60_000;

/**
 * The browser's UI actions (lib/auditTrack.ts) into access_log, as
 * `ui_event` rows. Not wrapped in withAudit: this IS the audit write, and a
 * generic "request" row per batch would only add noise.
 *
 * Nothing from the page is trusted as-is: unknown events are dropped, every
 * property goes through cleanProps() (identifiers only — no text, no values),
 * and a requisition id is kept only when the record belongs to the caller's
 * own facility, so a page cannot stamp another facility's record into its log.
 */
export async function POST(request: Request) {
  const user = await requireUser();
  if (user instanceof Response) return user;

  const body = (await request.json().catch(() => null)) as { events?: unknown } | null;
  const raw = Array.isArray(body?.events) ? body.events.slice(0, MAX_EVENTS) : [];
  const now = Date.now();

  const events = raw.flatMap((e) => {
    const ev = e as { event?: unknown; at?: unknown; props?: unknown } | null;
    if (!ev || !isUiEvent(ev.event)) return [];
    const clientAt = typeof ev.at === "string" ? Date.parse(ev.at) : NaN;
    const at = Math.abs(clientAt - now) < CLOCK_SLACK_MS ? clientAt : now;
    return [{ event: ev.event, at: new Date(at).toISOString(), props: cleanProps(ev.props) }];
  });
  if (events.length === 0) return new Response(null, { status: 204 });

  // Requisition numbers for the list view, and the facility check.
  const ids = [...new Set(events.map((e) => e.props.requisitionId).filter((id): id is string => Boolean(id)))];
  // super_admin reaches every facility; anyone else only their own.
  // A non-admin with no facility gets nothing rather than "every facility".
  const scope = user.role === "super_admin" ? null : user.facilityId;
  const owned = await (user.role !== "super_admin" && !scope ? Promise.resolve(new Map()) : requisitionLabelsFor(ids, scope)).catch(
    () => new Map<string, { number: string | null; facilityId: string | null }>()
  );

  const ip = clientIp(request.headers);
  const userAgent = request.headers.get("user-agent");
  await insertAccessRows(
    events.map(({ event, at, props }) => {
      const req = props.requisitionId ? owned.get(props.requisitionId) : undefined;
      const ui: UiEventProps = { ...props };
      if (!req) delete ui.requisitionId;
      return {
        at,
        user_id: user.id,
        user_email: user.email,
        actor_role: user.role,
        session_id: user.sessionId,
        action: "ui_event",
        event,
        source: "client",
        method: null,
        route: null,
        outcome: event === "client.error" ? "failed" : "success",
        requisition_id: req ? props.requisitionId : null,
        requisition_number: req?.number ?? null,
        facility_id: req?.facilityId ?? user.facilityId,
        ip_address: ip,
        user_agent: userAgent,
        details: { ui },
      };
    })
  );
  return new Response(null, { status: 204 });
}
