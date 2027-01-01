// The right-click menu of a tab: where it can go, as pictures; its pane; then closing tabs and
// the file's own actions (as in Files).

import type { TabKey } from '../dock/layout';
import { fileOf, isFileTab, isTextTab, paneOf, placeOf, shownTabs } from '../dock/moves';
import { absolutePath, fileById, store } from '../state/appState';
import { closeTabs } from '../state/codeFiles';
import { canArrange, foldPane, hideTab, layoutNow, maximizePane, placePanel, splitTab } from '../state/dock';
import { canShowChanges } from '../state/git';
import { withShortcut } from '../state/keybindings';
import { copyText, revealInFileManager } from '../state/workspace';
import { showChanges } from './changes';
import type { MenuEntry, MenuPictures } from './menu';

export function tabMenu(tab: TabKey, rename?: () => void): (MenuEntry | MenuPictures)[] {
  const { dock } = store.get();
  const pane = paneOf(dock, tab);
  if (!pane) return [];
  const about: MenuEntry[] = [
    { label: withShortcut(dock.max === pane ? 'Restore' : 'Maximize', 'maximizePane'), run: () => maximizePane(pane) },
  ];
  if (layoutNow().panes.get(pane)?.foldable) about.push({ label: 'Fold', run: () => foldPane(pane) });

  if (!isFileTab(tab)) {
    const at = placeOf(dock, pane);
    const place = (where: 'left' | 'bottom' | 'right', label: string, icon: 'plLeft' | 'plBottom' | 'plRight') => ({
      label,
      icon,
      on: at === where,
      run: () => placePanel(tab, where),
    });
    return [
      ...(canArrange()
        ? [{ pictures: [place('left', 'Left', 'plLeft'), place('bottom', 'Bottom', 'plBottom'), place('right', 'Right', 'plRight')] }, null]
        : []),
      ...about,
      { label: 'Hide', run: () => hideTab(tab) },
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
  // A file's changes have one view: alone in a pane, they have nowhere to go.
  const splits = canArrange() && (isTextTab(tab) || shownTabs(dock, pane).length > 1);
  return [
    ...(splits
      ? [
          {
            pictures: [
              split('left', 'Split left', 'plLeft'),
              split('bottom', 'Split bottom', 'plBottom'),
              split('right', 'Split right', 'plRight'),
            ],
          },
          null,
        ]
      : []),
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
