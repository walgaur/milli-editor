// The list of actions (actions.ts), for the parts of the page that show or run them: main.ts
// hands it over before anything is built.
import type { ActionId, EditorActionId } from '../actions';
import type { IconName } from '../util/icons';
import { activeFile } from './appState';
import { runEditorAction } from './editorBridge';

interface Described {
  /** Its name in Settings → Keyboard; elsewhere too, unless `now` has another. */
  label: string;
  group: 'General' | 'Layout' | 'Terminal' | 'Editing' | 'Multiple cursors' | 'Search';
  /** Its shortcut until someone changes it ("Mod" is Ctrl, or Cmd on macOS). None: it has none at first. */
  key?: string;
  /** More words the command bar finds it by. */
  words?: string;
}

export interface Action extends Described {
  icon?: IconName | (() => IconName);
  /** What the command bar calls it at the moment; false: it can't be done now, and isn't offered. */
  now?(): string | false;
  /** In the command bar: only once searched for, or not at all. Unset: always. */
  bar?: 'searched' | 'never';
  /** `byKey`: with its shortcut, for the few that do something else then. */
  run(byKey: boolean): void;
  /** The shortcut works with the keyboard in a terminal too (or does this there); else the shell gets it. */
  terminal?: true | (() => void);
  /** The shortcut works on the board too; else Excalidraw gets it. */
  board?: true;
}

/** One of the editor's own (engines/): offered in the command bar once searched for. */
export type EditorAction = Described;

export type ListedAction = Action & { id: ActionId; editor: boolean };

const list = new Map<ActionId, ListedAction>();

export function registerActions(all: Record<ActionId, Action | EditorAction>): void {
  for (const [name, action] of Object.entries(all)) {
    const id = name as ActionId;
    list.set(id, 'run' in action ? { ...action, id, editor: false } : editors(id as EditorActionId, action));
  }
}

function editors(id: EditorActionId, action: EditorAction): ListedAction {
  return {
    ...action,
    id,
    editor: true,
    bar: 'searched',
    now: () => activeFile()?.status === 'ready' && action.label,
    run: () => runEditorAction(id),
  };
}

/** All of them, in order. */
export const actions = (): ListedAction[] => [...list.values()];

export function actionOf(id: ActionId): ListedAction {
  const action = list.get(id);
  if (!action) throw new Error(`unknown action ${id}`);
  return action;
}

/** Does it, as a press on a button or in a menu. */
export const runAction = (id: ActionId): void => actionOf(id).run(false);

/** What it's called at the moment. */
export function nameNow({ now, label }: ListedAction): string {
  return now?.() || label;
}
