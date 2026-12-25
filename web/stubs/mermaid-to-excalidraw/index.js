// Stands in for Excalidraw's Mermaid import (package.json's overrides put it there): the
// real one brings Mermaid, d3, Cytoscape and KaTeX, some 120 packages and 1 MB of
// the binary, for a menu item the board hides (styles/components/board.css). Excalidraw also
// tries it on pasted text that looks like Mermaid; when it fails, the text is pasted as is.
export function parseMermaidToExcalidraw() {
  return Promise.reject(new Error("Milli's board doesn't import Mermaid"));
}
