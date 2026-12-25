#!/bin/sh
# Fetches VS Code's grammars, which the Monaco engine colours code with, from VS Code's
# public repository at the release below (never from an installed editor). For a
# new language, add its grammar here (see extensions/ in that repository), a row to
# web/src/engines/vscode/NOTICE.md, and the language to web/src/languages.ts. To update,
# change the release. The files' content isn't changed, only their spacing.
set -eu
release=1.143.0
grammars="
cpp/syntaxes/c.tmLanguage.json
cpp/syntaxes/cpp.tmLanguage.json
cpp/syntaxes/cpp.embedded.macro.tmLanguage.json
python/syntaxes/MagicPython.tmLanguage.json
python/syntaxes/MagicRegExp.tmLanguage.json
javascript/syntaxes/JavaScript.tmLanguage.json
java/syntaxes/java.tmLanguage.json
go/syntaxes/go.tmLanguage.json
"

cd "$(dirname "$0")/../web/src/engines/vscode"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for path in $grammars; do
	file=grammars/$(basename "$path")
	curl -fsSL "https://raw.githubusercontent.com/microsoft/vscode/$release/extensions/$path" -o "$tmp/file"
	node -e '
		const fs = require("fs");
		fs.writeFileSync(process.argv[2], JSON.stringify(JSON.parse(fs.readFileSync(process.argv[1], "utf8"))));
	' "$tmp/file" "$tmp/json"
	mv "$tmp/json" "$file"
	echo "$file"
done
