#!/bin/sh
# Fetches VS Code's grammars, which the Monaco engine colours code with, from VS Code's
# public repository at the release below (never from an installed editor), and TOML's, which
# VS Code has none for, from its extension's. For a new language, add its grammar here (see
# extensions/ in VS Code's repository), a row to web/src/engines/vscode/NOTICE.md, and the
# language to web/src/languages.ts. To update, change the release. The files' content isn't
# changed, only their spacing.
set -eu
release=1.143.0
vscode=https://raw.githubusercontent.com/microsoft/vscode/$release/extensions
taplo=https://raw.githubusercontent.com/tamasfe/taplo/1c96904b014d2bc9fe998eae2c7d17c7c6fe204a/editors/vscode
grammars="
$vscode/cpp/syntaxes/c.tmLanguage.json
$vscode/cpp/syntaxes/cpp.tmLanguage.json
$vscode/cpp/syntaxes/cpp.embedded.macro.tmLanguage.json
$vscode/python/syntaxes/MagicPython.tmLanguage.json
$vscode/python/syntaxes/MagicRegExp.tmLanguage.json
$vscode/javascript/syntaxes/JavaScript.tmLanguage.json
$vscode/java/syntaxes/java.tmLanguage.json
$vscode/go/syntaxes/go.tmLanguage.json
$vscode/json/syntaxes/JSON.tmLanguage.json
$vscode/markdown-basics/syntaxes/markdown.tmLanguage.json
$vscode/yaml/syntaxes/yaml.tmLanguage.json
$vscode/yaml/syntaxes/yaml-1.0.tmLanguage.json
$vscode/yaml/syntaxes/yaml-1.1.tmLanguage.json
$vscode/yaml/syntaxes/yaml-1.2.tmLanguage.json
$vscode/yaml/syntaxes/yaml-1.3.tmLanguage.json
$vscode/yaml/syntaxes/yaml-embedded.tmLanguage.json
$taplo/toml.tmLanguage.json
"

cd "$(dirname "$0")/../web/src/engines/vscode"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for url in $grammars; do
	file=grammars/$(basename "$url")
	curl -fsSL "$url" -o "$tmp/file"
	node -e '
		const fs = require("fs");
		fs.writeFileSync(process.argv[2], JSON.stringify(JSON.parse(fs.readFileSync(process.argv[1], "utf8"))));
	' "$tmp/file" "$tmp/json"
	mv "$tmp/json" "$file"
	echo "$file"
done
