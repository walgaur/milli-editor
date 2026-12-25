# VS Code grammars and themes

These files are used, with only their spacing changed, by the Monaco engine to color code exactly as VS Code does
(with `vscode-textmate` and `vscode-oniguruma`, the same libraries VS Code uses).

They are those of VS Code 1.143.0, from `extensions/` in
https://github.com/microsoft/vscode/tree/1.143.0:

| File                                                                           | From                     | Origin                              | License |
| ------------------------------------------------------------------------------ | ------------------------ | ----------------------------------- | ------- |
| `themes/*.json`                                                                | `theme-defaults/themes/` | Microsoft VS Code                   | MIT     |
| `grammars/c.tmLanguage.json`                                                   | `cpp/syntaxes/`          | jeff-hykin/better-c-syntax 1.13.2   | MIT     |
| `grammars/cpp.tmLanguage.json`, `grammars/cpp.embedded.macro.tmLanguage.json`  | `cpp/syntaxes/`          | jeff-hykin/better-cpp-syntax 1.17.4 | MIT     |
| `grammars/MagicPython.tmLanguage.json`, `grammars/MagicRegExp.tmLanguage.json` | `python/syntaxes/`       | MagicStack/MagicPython              | MIT     |
| `grammars/JavaScript.tmLanguage.json`                                          | `javascript/syntaxes/`   | microsoft/TypeScript-TmLanguage     | MIT     |
| `grammars/java.tmLanguage.json`                                                | `java/syntaxes/`         | redhat-developer/vscode-java        | MIT     |
| `grammars/go.tmLanguage.json`                                                  | `go/syntaxes/`           | worlpaker/go-syntax 0.8.6           | MIT     |

VS Code: Copyright (c) Microsoft Corporation. Licensed under the MIT License.
See https://github.com/microsoft/vscode/blob/main/LICENSE.txt and VS Code's ThirdPartyNotices.txt
for the grammar authors' notices.

To update: change the release in `scripts/vscode-grammars.sh` and run it (it fetches the
grammars); copy the themes from the same release.
