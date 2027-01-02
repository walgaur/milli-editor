// The layouts to pick from, as small pictures, and the table of where each panel is. Both are in
// the Layout button's menu in the top bar, and in Settings → Layout.

import type { TabKey } from '../dock/layout';
import { type Place, shownAt, terminalsOf } from '../dock/moves';
import { PANELS, type PanelId } from '../dock/panels';
import type { Preset } from '../dock/presets';
import type { SavedNode } from '../dock/saved';
import { actionOf, nameNow, runAction } from '../state/actionRegistry';
import { showToast, store } from '../state/appState';
import { canArrange, hideTerminals, putPanel, setPresets, takePanelAway } from '../state/dock';
import { withShortcut } from '../state/keybindings';
import { canSave, MAX_NAME, mine, pickPreset, presetInUse, ready, removePreset, renamePreset, savePreset } from '../state/presets';
import { placeTerminals } from '../state/terminal';
import { h } from '../util/dom';
import { type Floating, openFloating, placeNear } from '../util/floating';
import { type IconName, icon } from '../util/icons';
import { type Kept, keyedList } from '../util/keyed';
import { editName } from './nameBox';

/** Something that shows the layout as it is, each time it's told to. */
interface Live {
  el: HTMLElement;
  sync(): void;
}

/** Where a panel can go. */
export const PLACES: readonly { place: Place; label: string; icon: IconName }[] = [
  { place: 'left', label: 'Left', icon: 'plLeft' },
  { place: 'bottom', label: 'Bottom', icon: 'plBottom' },
  { place: 'right', label: 'Right', icon: 'plRight' },
  { place: 'float', label: 'Floating', icon: 'plFloat' },
  { place: 'drop', label: 'Drop-down', icon: 'dropdown' }, // for terminals
];

// ---------------------------------------------------------------- pictures

/** What a pane is for, for its colour in the picture. */
function kindOf(tabs: readonly string[]): string {
  if (tabs.includes('code')) return 'code';
  return tabs.includes(':board') ? 'board' : tabs.every((k) => k === ':files') ? 'files' : 'panel';
}

function pictureOf(n: SavedNode): HTMLElement {
  const el =
    'kids' in n
      ? h('span', { class: `layout-${n.dir}` }, n.kids.map(pictureOf))
      : h('span', { class: `layout-pane${n.folded ? ' folded' : ''}`, dataset: { kind: kindOf(n.tabs) } });
  el.style.flexGrow = String(n.size ?? 1);
  return el;
}

function picture(preset: Preset): HTMLElement {
  const windows = (preset.floating ?? []).map((f) => {
    const el = h('span', { class: 'layout-pane floating', dataset: { kind: kindOf(f.tabs) } });
    const part = (at: number, whole: number): string => `${Math.round(Math.max(0, Math.min(1, at / (whole || 1))) * 100)}%`;
    Object.assign(el.style, { left: part(f.x, f.of?.w), top: part(f.y, f.of?.h), width: part(f.w, f.of?.w), height: part(f.h, f.of?.h) });
    return el;
  });
  return h('span', { class: 'layout-picture', attrs: { 'aria-hidden': 'true' } }, [pictureOf(preset.tree), ...windows]);
}

/** Every layout: a press puts everything where it says. Someone's own can be renamed and removed. */
export function layoutPictures(): Live {
  const list = h('div', { class: 'layout-list', attrs: { role: 'group', 'aria-label': 'Layouts' } });

  function createTile({ preset, own }: { preset: Preset; own: boolean }): Kept<{ preset: Preset; own: boolean }> {
    const pick = h(
      'button',
      { class: 'layout-pick', attrs: { type: 'button', 'aria-label': preset.name }, on: { click: () => void pickPreset(preset) } },
      [picture(preset), own ? null : h('span', { class: 'layout-name', text: preset.name })],
    );
    const el = h('div', { class: 'layout-tile' }, [pick]);
    if (own) {
      const name = h('button', {
        class: 'layout-name',
        text: preset.name,
        title: 'Rename',
        attrs: { type: 'button', 'aria-label': `Rename ${preset.name}` },
        on: {
          click: () =>
            editName(name, {
              value: preset.name,
              label: 'Name of the layout',
              maxLength: MAX_NAME,
              saveOnLeave: true,
              save: async (to) => renamePreset(preset, to),
              done: (left) => !left && name.isConnected && name.focus(),
            }),
        },
      });
      const remove = h(
        'button',
        {
          class: 'layout-remove',
          title: 'Remove',
          attrs: { type: 'button', 'aria-label': `Remove ${preset.name}` },
          on: { click: () => takeAway(preset) },
        },
        [icon('closeSmall', 11)],
      );
      el.append(name, remove);
    }
    return { el };
  }

  // A name is a layout's own: renamed, it's drawn anew.
  const show = keyedList<{ preset: Preset; own: boolean }>(list, ({ preset, own }) => `${own}|${preset.name}`, createTile);
  const save = h(
    'button',
    {
      class: 'layout-pick layout-save',
      title: 'Keep the layout as it is now',
      attrs: { type: 'button' },
      on: { click: savePreset },
    },
    [h('span', { class: 'layout-picture' }, [icon('plus')]), h('span', { class: 'layout-name', text: 'Save' })],
  );
  const el = h('div', { class: 'layouts' }, [list, save]);

  return {
    el,
    sync() {
      const all = [...ready().map((preset) => ({ preset, own: false })), ...mine().map((preset) => ({ preset, own: true }))];
      show(all);
      const now = presetInUse();
      all.forEach(({ preset }, i) => list.children[i].firstElementChild?.setAttribute('aria-pressed', String(preset === now)));
      save.hidden = !canSave();
      el.inert = !canArrange();
    },
  };
}

/** Removes one, and offers it back. */
function takeAway(preset: Preset): void {
  const at = mine().indexOf(preset);
  removePreset(preset);
  const back = (): void => setPresets([...mine().slice(0, at), preset, ...mine().slice(at)]);
  showToast(`Removed “${preset.name}”`, 'info', { label: 'Undo', run: back, brief: true });
}

// ---------------------------------------------------------------- the table of places

/** Each panel against the places it can be: a press puts it there, or hides it where it is. */
export function placesTable(): Live {
  const head = h('div', { class: 'places-row places-head', attrs: { role: 'row' } }, [
    h('span', { attrs: { role: 'columnheader', 'aria-label': 'Panel' } }),
    ...PLACES.map((p) => h('span', { text: p.label, attrs: { role: 'columnheader' } })),
  ]);
  const terminal = (): TabKey | undefined => {
    const all = terminalsOf(store.get().dock);
    return all.find((k) => shownAt(store.get().dock, k) !== '') ?? all[0];
  };
  const lines: { name: string; icon: IconName; tab(): TabKey | undefined; put(to: Place): void; hide(): void }[] = [
    ...(Object.keys(PANELS) as PanelId[]).map((id) => ({
      name: PANELS[id].title as string,
      icon: PANELS[id].icon as IconName,
      tab: (): TabKey => `:${id}`,
      put: (to: Place) => putPanel(`:${id}`, to),
      hide: () => takePanelAway(`:${id}`),
    })),
    { name: 'Terminal', icon: 'terminal', tab: terminal, put: (to) => void placeTerminals(to), hide: hideTerminals },
  ];
  const rows = lines.map((line) => {
    const cells = PLACES.filter(({ place }) => place !== 'drop' || line.name === 'Terminal').map(({ place, label, icon: drawing }) => {
      const button = h(
        'button',
        { class: 'place', title: label, attrs: { type: 'button', 'aria-label': `${line.name}: ${label.toLowerCase()}` } },
        [icon(drawing)],
      );
      button.addEventListener('click', () => (button.getAttribute('aria-pressed') === 'true' ? line.hide() : line.put(place)));
      return { place, button };
    });
    const el = h('div', { class: 'places-row', attrs: { role: 'row' } }, [
      h('span', { class: 'places-name', attrs: { role: 'rowheader' } }, [icon(line.icon), h('span', { text: line.name })]),
      ...cells.map((c) => h('span', { attrs: { role: 'cell' } }, [c.button])),
    ]);
    return { line, cells, el };
  });
  const el = h('div', { class: 'places', attrs: { role: 'table', 'aria-label': 'Where the panels are' } }, [
    head,
    ...rows.map((r) => r.el),
  ]);
  return {
    el,
    sync() {
      const { dock, settings } = store.get();
      for (const { line, cells, el: one } of rows) {
        const tab = line.tab();
        const at = tab ? shownAt(dock, tab) : '';
        for (const { place, button } of cells) button.setAttribute('aria-pressed', String(place === at));
        if (line.name === 'Terminal') one.hidden = !settings.terminal.enabled;
      }
      el.inert = !canArrange();
    },
  };
}

// ---------------------------------------------------------------- the button's menu

/** Arrow keys go to the nearest button that way. */
function arrowsBetweenButtons(el: HTMLElement): void {
  el.addEventListener('keydown', (e) => {
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const from = e.target instanceof HTMLButtonElement ? e.target : null;
    if (!way || !from) return;
    e.preventDefault();
    const middle = (b: Element): { x: number; y: number } => {
      const r = b.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    const a = middle(from);
    let best: HTMLElement | undefined;
    let least = Number.POSITIVE_INFINITY;
    for (const button of el.querySelectorAll<HTMLElement>('button')) {
      if (button === from || button.getClientRects().length === 0) continue;
      const b = middle(button);
      const ahead = (b.x - a.x) * way[0] + (b.y - a.y) * way[1];
      const aside = Math.abs((b.x - a.x) * way[1]) + Math.abs((b.y - a.y) * way[0]);
      if (ahead < 8 || ahead + aside * 3 >= least) continue;
      least = ahead + aside * 3;
      best = button;
    }
    best?.focus();
  });
}

/** Opens the menu below its button, or closes it. */
export function layoutMenu(button: HTMLElement): () => void {
  let open: Floating | null = null;
  return () => {
    if (open) {
      open.close();
      return;
    }
    const pictures = layoutPictures();
    const places = placesTable();
    const label = (): string => withShortcut(nameNow(actionOf('toggleBar')), 'toggleBar');
    const bar = h('button', {
      class: 'menu-item',
      attrs: { type: 'button' },
      on: {
        click: () => {
          open?.close();
          runAction('toggleBar');
        },
      },
    });
    const sync = (): void => {
      pictures.sync();
      places.sync();
      bar.textContent = label();
      bar.disabled = !canArrange(); // a narrow window always has it
    };
    const menu = h('div', { class: 'popover layout-menu', attrs: { role: 'dialog', 'aria-label': 'Layout' } }, [
      pictures.el,
      places.el,
      h('div', { class: 'menu-separator' }),
      bar,
    ]);
    arrowsBetweenButtons(menu);
    sync();
    const stop = store.subscribe(sync);
    open = openFloating(menu, {
      anchor: button,
      place: () => {
        sync(); // (a wide window has one layout more)
        placeNear(menu, button, 'below', 'end');
      },
      onClose: () => {
        stop();
        open = null;
      },
    });
    (menu.querySelector<HTMLElement>('[aria-pressed="true"]') ?? menu.querySelector('button'))?.focus({ preventScroll: true });
  };
}
