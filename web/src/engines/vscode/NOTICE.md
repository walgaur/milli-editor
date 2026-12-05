# VS Code grammars and themes

These files are used, unmodified, by the Monaco engine to color code exactly as VS Code does
(with `vscode-textmate` and `vscode-oniguruma`, the same libraries VS Code uses).

They were copied from VS Code 1.143 (the VSCodium 1.143.17232 build), from
`resources/app/extensions/`:

| File                                                                           | From                     | Origin                              | License |
| ------------------------------------------------------------------------------ | ------------------------ | ----------------------------------- | ------- |
| `themes/*.json`                                                                | `theme-defaults/themes/` | Microsoft VS Code                   | MIT     |
| `grammars/c.tmLanguage.json`                                                   | `cpp/syntaxes/`          | jeff-hykin/better-c-syntax 1.13.2   | MIT     |
| `grammars/cpp.tmLanguage.json`, `grammars/cpp.embedded.macro.tmLanguage.json`  | `cpp/syntaxes/`          | jeff-hykin/better-cpp-syntax 1.17.4 | MIT     |
| `grammars/MagicPython.tmLanguage.json`, `grammars/MagicRegExp.tmLanguage.json` | `python/syntaxes/`       | MagicStack/MagicPython              | MIT     |
| `grammars/JavaScript.tmLanguage.json`                                          | `javascript/syntaxes/`   | microsoft/TypeScript-TmLanguage     | MIT     |
| `grammars/java.tmLanguage.json`                                                | `java/syntaxes/`         | redhat-developer/vscode-java        | MIT     |

VS Code: Copyright (c) Microsoft Corporation. Licensed under the MIT License.
See https://github.com/microsoft/vscode/blob/main/LICENSE.txt and VS Code's ThirdPartyNotices.txt
for the grammar authors' notices.

To update: copy the same files from a newer VS Code (or VSCodium) installation.
