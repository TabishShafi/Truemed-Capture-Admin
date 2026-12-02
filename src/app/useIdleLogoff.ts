"use client";

import { useEffect, useRef } from "react";
import { signOut } from "@/lib/apiClient";

const IDLE_LIMIT_MS = 15 * 60 * 1000;
const WARN_BEFORE_MS = 60_000;
/** A scroll wheel fires continuously; one nudge per five seconds is all the timer needs. */
const WHEEL_THROTTLE_MS = 5000;

/**
 * Automatic logoff after inactivity — HIPAA §164.312(a)(2)(iii). A
 * requisition left open on an unattended workstation in a shared lab area is
 * PHI on display to whoever walks past, and this is the control for that.
 *
 * Fifteen minutes: long enough not to interrupt someone working through a
 * batch, short enough to matter. Extraction running in the background is
 * unaffected — it runs server-side and finishes regardless. One minute before
 * the limit `onWarn` fires so the screen can say so; any activity cancels it.
 *
 * Shared by every signed-in screen (queue, admin, the extract page) so none of
 * them can quietly be the one without it.
 */
export function useIdleLogoff({ onWarn }: { onWarn?: () => void } = {}) {
  // Through a ref so an inline callback does not re-arm the listeners each render.
  const warnRef = useRef(onWarn);
  useEffect(() => {
    warnRef.current = onWarn;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let warnTimer: ReturnType<typeof setTimeout>;
    let lastWheel = 0;

    const reset = () => {
      clearTimeout(timer);
      clearTimeout(warnTimer);
      warnTimer = setTimeout(() => warnRef.current?.(), IDLE_LIMIT_MS - WARN_BEFORE_MS);
      timer = setTimeout(() => {
        // A navigation (see signOut): the route signs out and lands on
        // /login?reason=idle. Navigating anywhere else here would cancel it.
        void signOut({ reason: "idle" });
      }, IDLE_LIMIT_MS);
    };
    const onWheel = () => {
      const now = Date.now();
      if (now - lastWheel < WHEEL_THROTTLE_MS) return;
      lastWheel = now;
      reset();
    };

    // Pointer, keyboard and deliberate scrolling. mousemove is left out: a
    // passing cursor would keep an unattended screen alive.
    const events: Array<keyof WindowEventMap> = ["mousedown", "keydown", "touchstart"];
    for (const e of events) window.addEventListener(e, reset, { passive: true });
    window.addEventListener("wheel", onWheel, { passive: true });
    reset();

    return () => {
      clearTimeout(timer);
      clearTimeout(warnTimer);
      for (const e of events) window.removeEventListener(e, reset);
      window.removeEventListener("wheel", onWheel);
    };
  }, []);
}
