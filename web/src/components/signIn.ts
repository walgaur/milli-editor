// Public mode's sign-in screen (the password, and the TOTP code when it's on) and Log out.
// The screen replaces the page when this browser isn't signed in yet. When it was signed
// out while working (unused for too long, signed in elsewhere), the screen goes over the
// page instead, so unsaved edits aren't lost: after signing in, they move to the reopened
// page the way "Use here" moves them.
import * as api from '../api/client';
import { ErrorCode, type SessionStatus } from '../api/types';
import { signedOutMessage } from '../state/access';
import { leaveEditor, useHere } from '../state/oneEditor';
import { flushPending, leavePage } from '../state/session';
import { hasUnsavedTabs } from '../state/tabs';
import { h, trapFocus } from '../util/dom';
import { logo } from '../util/logo';
import { confirmDialog } from './confirmDialog';

/** Shows the sign-in screen: instead of the page, or (`over`) on top of it. */
export function showSignIn(status: SessionStatus, over: boolean): void {
  document.querySelector('.sign-in-layer')?.remove();
  const note = signedOutMessage(status.ended);
  const card = h('form', { class: 'sign-in-card', attrs: { novalidate: '' } }, [
    logo('hero'),
    note ? h('p', { class: 'sign-in-note', text: note }) : null,
  ]);
  const layer = h('div', { class: `sign-in-layer${over ? ' over' : ''}` }, [card]);

  buildForm(card, status, over);

  if (over) {
    // The page stays underneath, out of reach until signed in.
    document.getElementById('app')?.setAttribute('inert', '');
    document.body.append(layer);
    trapFocus(layer);
  } else {
    document.body.replaceChildren(layer);
  }
  card.querySelector<HTMLInputElement>('input[type="password"]')?.focus();
}

function buildForm(card: HTMLElement, status: SessionStatus, over: boolean): void {
  // Password managers file the password under a user name: Milli has one user.
  const user = h('input', {
    class: 'sign-in-user',
    attrs: { type: 'text', name: 'username', autocomplete: 'username', value: 'milli', tabindex: '-1', 'aria-hidden': 'true' },
  });
  const password = h('input', {
    class: 'input',
    attrs: { type: 'password', name: 'password', autocomplete: 'current-password', 'aria-label': 'Password', placeholder: 'Password' },
  });
  const code = status.totp
    ? h('input', {
        class: 'input sign-in-code',
        attrs: {
          type: 'text',
          name: 'code',
          inputmode: 'numeric',
          autocomplete: 'one-time-code',
          maxlength: '10',
          'aria-label': 'Code from your authenticator app',
          placeholder: 'Code from your authenticator app',
        },
      })
    : null;
  const error = h('p', { class: 'sign-in-error', attrs: { role: 'alert' } });
  const button = h('button', { class: 'btn btn-primary', text: 'Sign in', attrs: { type: 'submit' } });
  card.append(user, password);
  if (code) card.append(code);
  card.append(error, button);

  card.addEventListener('submit', (e) => {
    e.preventDefault();
    if (button.disabled) return;
    if (!password.value) {
      password.focus();
      return;
    }
    if (code && !code.value.trim()) {
      code.focus();
      return;
    }
    button.disabled = true;
    error.textContent = '';
    void api
      .signIn(password.value, code?.value.trim() ?? '')
      .then(() => signedIn(over))
      .catch((err: unknown) => {
        button.disabled = false;
        error.textContent = signInError(err);
        if (api.isApiError(err, ErrorCode.WrongSignIn) && code) {
          code.value = ''; // a code works once: the next try needs the next one
          code.focus();
        } else {
          password.focus();
        }
      });
  });
}

function signInError(err: unknown): string {
  if (api.isApiError(err, ErrorCode.WrongSignIn)) return 'Wrong password or code.';
  if (api.isApiError(err, ErrorCode.NotSetUp)) return 'Public mode isn’t set up on the server: run milli config set mode public there.';
  return api.errorMessage(err);
}

/** Signed in: open the page (with this page's unsaved edits when it was signed out while working). */
async function signedIn(over: boolean): Promise<void> {
  if (!over) {
    location.reload();
    return;
  }
  await leaveEditor(); // hands the open files and unsaved edits over through the server
  useHere();
}

/** Log out (asks first when there are unsaved edits, which would be lost). */
export async function logOut(): Promise<void> {
  if (hasUnsavedTabs()) {
    const choice = await confirmDialog({
      title: 'Log out with unsaved changes?',
      message: 'Files you haven’t saved lose their changes.',
      buttons: [
        { label: 'Log Out', value: 'out', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice !== 'out') return;
  }
  await flushPending(); // settings, layout and test cases still waiting to be saved
  leavePage();
  try {
    await api.logOut();
  } catch {
    // Signed out already: the reload shows the sign-in screen either way.
  }
  location.reload();
}
