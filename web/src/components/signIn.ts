// The sign-in screen (the password) and Log out. The screen
// replaces the page whenever this browser isn't signed in: when it was signed out while
// working, the page was reloaded first (session.ts), so nothing of the code is left. While
// Milli is open in another browser, signing in asks first: "Open it here?" ends the
// session there.
import * as api from '../api/client';
import { ErrorCode, type SessionStatus, type TakeOver } from '../api/types';
import { signedOutMessage, when } from '../state/access';
import { flushPending } from '../state/flush';
import { leavePage } from '../state/session';
import { hasUnsavedTabs } from '../state/tabs';
import { h, trapFocus } from '../util/dom';
import { logo } from '../util/logo';
import { confirmDialog } from './confirmDialog';

/** Shows the sign-in screen in place of the page. */
export function showSignIn(status: SessionStatus): void {
  const note = signedOutMessage(status.ended);
  const card = h('div', { class: 'sign-in-card' }, [logo('hero')]);
  const layer = h('div', { class: 'sign-in-layer' }, [card]);
  document.body.replaceChildren(layer);
  trapFocus(layer);
  showForm(card, status, note);
}

/** The form: password (always: it may be left empty when Milli has none), code, Sign in. */
function showForm(card: HTMLElement, status: SessionStatus, note: string): void {
  // Password managers file the password under a user name: Milli has one user.
  const user = h('input', {
    class: 'sign-in-user',
    attrs: { type: 'text', name: 'username', autocomplete: 'username', value: 'milli', tabindex: '-1', 'aria-hidden': 'true' },
  });
  const password = h('input', {
    class: 'input',
    attrs: { type: 'password', name: 'password', autocomplete: 'current-password', 'aria-label': 'Password', placeholder: 'Password' },
  });
  const error = h('p', { class: 'sign-in-error', attrs: { role: 'alert' } });
  const button = h('button', { class: 'btn btn-primary', text: 'Sign in', attrs: { type: 'submit' } });
  const form = h('form', { class: 'sign-in-form', attrs: { novalidate: '' } }, [
    note ? h('p', { class: 'sign-in-note', text: note, dataset: { reason: status.ended?.reason ?? '' } }) : null,
    user,
    password,
    error,
    button,
  ]);
  card.querySelector('.sign-in-form, .sign-in-ask')?.remove();
  card.append(form);
  password.focus();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (button.disabled) return;
    if (status.password && !password.value) {
      password.focus();
      return;
    }
    button.disabled = true;
    error.textContent = '';
    void api
      .signIn(password.value)
      .then((res) => {
        if (res.takeOver) askToTakeOver(card, status, res.takeOver);
        else location.reload();
      })
      .catch((err: unknown) => {
        button.disabled = false;
        error.textContent = signInError(err);
        error.dataset.code = api.isApiError(err) ? err.code : '';
        password.focus();
      });
  });
}

/** Milli is open in another browser: open it here (ending it there), or not. */
function askToTakeOver(card: HTMLElement, status: SessionStatus, other: TakeOver): void {
  const error = h('p', { class: 'sign-in-error', attrs: { role: 'alert' } });
  const open = h('button', { class: 'btn btn-primary', text: 'Open here', attrs: { type: 'button' } });
  const cancel = h('button', { class: 'btn', text: 'Cancel', attrs: { type: 'button' } });
  const ask = h('div', { class: 'sign-in-ask' }, [
    h('p', { class: 'sign-in-note', text: `Milli is active in another browser (${other.ip}, since ${when(other.since)}).` }),
    h('p', { text: 'Open it here? It closes there, and unsaved changes there are lost.' }),
    error,
    h('div', { class: 'sign-in-actions' }, [cancel, open]),
  ]);
  card.querySelector('.sign-in-form, .sign-in-ask')?.remove();
  card.append(ask);
  open.focus();

  cancel.addEventListener('click', () => showForm(card, status, ''));
  open.addEventListener('click', () => {
    open.disabled = true;
    void api
      .takeOver(other.ticket)
      .then(() => location.reload())
      .catch((err: unknown) => {
        if (api.isApiError(err, ErrorCode.SignInExpired)) {
          showForm(card, status, 'That took too long: sign in again.');
          return;
        }
        open.disabled = false;
        error.textContent = api.errorMessage(err);
      });
  });
}

function signInError(err: unknown): string {
  if (api.isApiError(err, ErrorCode.WrongSignIn)) return 'Wrong password.';
  if (api.isApiError(err, ErrorCode.NotSetUp)) return 'Milli isn’t set up on the server: run milli setup there.';
  return api.errorMessage(err);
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
