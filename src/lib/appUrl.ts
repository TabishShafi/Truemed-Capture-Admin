// The origin every emailed link points back to. SERVER ONLY.
//
// From the environment, NEVER from the request's Host header. A header the
// caller controls, interpolated into a link mailed to somebody else, is a
// password-reset or invite link that resolves to an attacker's server — with
// the victim's real single-use token attached to it.
import "server-only";

export function appUrl(): string {
  const url = process.env.APP_URL;
  if (!url) {
    throw new Error(
      "Missing APP_URL — see .env.example. Invite and password-reset links need it to know where to send people back to."
    );
  }
  return url.replace(/\/$/, "");
}

/**
 * The capture app's origin. Invites are accepted there (/accept-invite lives
 * only in capture), so invite and resend links point at it, not at admin.
 */
export function captureUrl(): string {
  const url = process.env.CAPTURE_URL;
  if (!url) throw new Error("Missing CAPTURE_URL — see .env.example. Invite links need the capture app's address.");
  return url.replace(/\/$/, "");
}
