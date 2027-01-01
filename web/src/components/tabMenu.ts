// The right-click menu of a tab: where it can go, as pictures; its pane; then closing tabs and
// the file's own actions (as in Files).

import type { TabKey, TerminalKey } from '../dock/layout';
import { fileOf, holderOf, isFileTab, isTerminal, isTextTab, type Place, paneOf, placeOf, shownTabs } from '../dock/moves';
import { PANELS, type PanelId } from '../dock/panels';
import { absolutePath, fileById, store } from '../state/appState';
import { closeTabs } from '../state/codeFiles';
import { canArrange, foldPane, hideTab, maximizePane, paneNow, placePanel, putBackWindow, splitTab } from '../state/dock';
import { canShowChanges } from '../state/git';
import { withShortcut } from '../state/keybindings';
import { closeTerminal, renameTerminal, terminalOf } from '../state/terminal';
import { copyText, revealInFileManager } from '../state/workspace';
import type { IconName } from '../util/icons';
import { showChanges } from './changes';
import type { MenuEntry, MenuPictures } from './menu';

/** Where a panel can go. */
const PLACES: readonly [Place, string, IconName][] = [
  ['left', 'Left', 'plLeft'],
  ['bottom', 'Bottom', 'plBottom'],
  ['right', 'Right', 'plRight'],
  ['float', 'Floating', 'plFloat'],
  ['drop', 'Drop-down', 'dropdown'],
];

export function tabMenu(tab: TabKey, rename?: () => void): (MenuEntry | MenuPictures)[] {
  const { dock } = store.get();
  const pane = paneOf(dock, tab);
  const at = pane && placeOf(dock, pane);
  const places = PLACES.filter(([where]) => where !== 'drop' || isTerminal(tab)).map(([where, label, icon]) => ({
    label,
    icon,
    on: at === where,
    run: () => placePanel(tab, where),
  }));
  // A part of another panel: it can only be given a place of its own.
  if (!pane) return canArrange() && !isFileTab(tab) ? [{ pictures: places }] : [];
  const full = at === 'drop' ? dock.drop.full : dock.max === pane;
  const about: MenuEntry[] = [{ label: withShortcut(full ? 'Restore' : 'Maximize', 'maximizePane'), run: () => maximizePane(pane) }];
  if (paneNow(pane)?.foldable) about.push({ label: 'Fold', run: () => foldPane(pane) });
  if (at === 'float') about.push({ label: 'Put back', run: () => putBackWindow(pane) });

  const terminalEntries = (key: TerminalKey): MenuEntry[] => [
    null,
    ...(rename ? [{ label: 'Rename', run: rename }] : []),
    ...(terminalOf(key)?.name ? [{ label: 'Use the automatic name', run: () => renameTerminal(key, '') }] : []),
    null,
    { label: 'Close', run: () => closeTerminal(key) },
  ];

  if (!isFileTab(tab)) {
    const holder = holderOf(tab);
    const hide = holder ? `Back into ${PANELS[holder.slice(1) as PanelId].title}` : 'Hide';
    return [
      ...(canArrange() ? [{ pictures: places }, null] : []),
      ...about,
      ...(isTerminal(tab) ? terminalEntries(tab) : [{ label: hide, run: () => hideTab(tab) }]),
    ];
  }

  const file = fileById(fileOf(tab));
  if (!file) return [];
  const { path, status } = file;
  const row = shownTabs(dock, pane).filter(isFileTab);
  const others = row.filter((k) => k !== tab);
  const right = row.slice(row.indexOf(tab) + 1);
  const split = (side: 'left' | 'bottom' | 'right', label: string, icon: 'plLeft' | 'plBottom' | 'plRight') => ({
    label,
    icon,
    run: () => void splitTab(tab, side),
  });
  // A file's changes have one view: alone in a pane, they can't be beside themselves. A window isn't split.
  const splits = at !== 'float' && (isTextTab(tab) || shownTabs(dock, pane).length > 1);
  const pictures = [
    ...(splits
      ? [split('left', 'Split left', 'plLeft'), split('bottom', 'Split bottom', 'plBottom'), split('right', 'Split right', 'plRight')]
      : []),
    { label: 'Float', icon: 'plFloat' as const, ...(at === 'float' ? { on: true } : {}), run: () => placePanel(tab, 'float') },
  ];
  return [
    ...(canArrange() ? [{ pictures }, null] : []),
    ...about,
    ...(isTextTab(tab) && canShowChanges(path) ? [{ label: 'Show Changes', run: () => void showChanges(path) }] : []),
    null,
    { label: 'Close', run: () => void closeTabs([tab]) },
    ...(others.length ? [{ label: 'Close Others', run: () => void closeTabs(others) }] : []),
    ...(right.length ? [{ label: 'Close to the Right', run: () => void closeTabs(right) }] : []),
    { label: 'Close All', run: () => void closeTabs(row) },
    null,
    { label: 'Copy Path', run: () => void copyText(absolutePath(path) ?? path, 'Path') },
    { label: 'Copy Relative Path', run: () => void copyText(path, 'Relative path') },
    { label: 'Open in File Manager', run: () => void revealInFileManager(path) },
    ...(rename && status !== 'loading' && status !== 'error' ? [null, { label: 'Rename', run: rename }] : []),
  ];
}
