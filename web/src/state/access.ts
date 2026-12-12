// Signing in, on the page's side: what the server says about this browser (GET /session),
// reporting typing, clicking and scrolling so the session isn't ended as unused (with a
// password), and why the browser was signed out. The screens are components/signIn.ts.
import * as api from '../api/client';
import type { SessionEnded, SessionStatus } from '../api/types';

let status: SessionStatus | null = null;
/** Minutes without use before the session ends, as last heard (for "signed out after …"). */
let signOutAfter: number | undefined;

/** Asks the server what signing in needs and whether this browser is signed in (null: it couldn't say). */
export async function checkAccess(): Promise<SessionStatus | null> {
  try {
    status = await api.getSession();
  } catch {
    return null;
  }
  if (status.signOutAfter) signOutAfter = status.signOutAfter;
  return status;
}

/** Milli has a password (without one, it never signs out a browser for going unused). */
export function hasPassword(): boolean {
  return status?.password === true;
}

/** Activity is reported at most this often (the shortest sign-out time is 5 minutes). */
const ACTIVITY_EVERY_MS = 30_000;

/**
 * With a password: tells the server when the person here types, clicks or scrolls, so the
 * session ends only when it's really unused. Background traffic (the live stream, a
 * running program's output) doesn't count.
 */
export function reportActivity(): void {
  if (!hasPassword()) return;
  let last = Date.now(); // loading the page after signing in counts
  const seen = (): void => {
    const now = Date.now();
    if (now - last < ACTIVITY_EVERY_MS) return;
    last = now;
    void api.reportActivity().catch(() => {}); // signed out: the client shows the sign-in screen
  };
  for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart']) {
    window.addEventListener(type, seen, { capture: true, passive: true });
  }
}

/** Why this browser was signed out, for the sign-in screen ("" when there's nothing to say). */
export function signedOutMessage(ended: SessionEnded | undefined): string {
  if (!ended) return '';
  switch (ended.reason) {
    case 'elsewhere':
      return `You were signed out: Milli was opened in another browser${ended.ip ? ` (${ended.ip})` : ''} at ${when(ended.at)}.`;
    case 'idle':
      return `You were signed out after ${signOutAfter ? `${signOutAfter} minutes` : 'a while'} without use.`;
    case 'logout':
      return 'You logged out.';
    case 'closed':
      return 'You were signed out: Milli wasn’t open in any tab for a while.';
    case 'command':
      return 'You were signed out from the command line (milli signout).';
    case 'password':
      return 'You were signed out: the password was changed.';
    case 'totp':
      return 'You were signed out: two-factor sign-in (TOTP) was changed.';
  }
  return '';
}

/** A time as "14:05", with the date when it isn't today. */
export function when(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'an unknown time';
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${time} on ${d.toLocaleDateString()}`;
}
