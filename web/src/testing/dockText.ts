// A layout as one line of text, for tests to compare.
import { isSplit, type Node } from '../dock/layout';
import { type Dock, shownTabs } from '../dock/moves';

/** "row(:files | f1* | :console :input*)": the tabs shown, the one in front marked; folded panes in []. */
export function dockText(d: Dock, node: Node | null = d.tree): string {
  if (!node) return '';
  if (isSplit(node)) {
    const kids = node.kids.map((k) => dockText(d, k)).filter(Boolean);
    return kids.length > 1 ? `${node.dir}(${kids.join(' | ')})` : (kids[0] ?? '');
  }
  const names = shownTabs(d, node.pane)
    .map((k) => (k === d.panes[node.pane].front ? `${k}*` : k))
    .join(' ');
  return node.folded ? `[${names}]` : names || (d.panes[node.pane].code ? 'empty' : '');
}
