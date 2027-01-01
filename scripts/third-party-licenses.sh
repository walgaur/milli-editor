#!/bin/sh
# Completes web/dist/THIRD_PARTY_LICENSES.md, the licence notices of everything Milli
# bundles. Vite writes the npm packages' part as it builds the page; this adds the notices
# of npm packages that come without one, the libraries inside monaco-editor, the VS Code
# grammars and themes, Go, and the Go modules the binary is built from. The file is embedded
# in the binary (it's in web/dist) and shipped in the archives and packages. Run after
# `npm run build`, from anywhere.
set -eu
cd "$(dirname "$0")/.."
out=web/dist/THIRD_PARTY_LICENSES.md
if [ ! -f "$out" ]; then
	echo "$out is missing: build the page first (cd web && npm run build)" >&2
	exit 1
fi

fence() { printf '\n```\n'; cat "$1"; printf '\n```\n'; }

# Run again (the page not rebuilt): what this added last time goes first.
sed -i '/^## Inside monaco-editor$/,$d' "$out"

# Go's licence: in its root, or where the distribution keeps it (Fedora's golang package).
go_license=""
for f in "$(go env GOROOT)/LICENSE" /usr/share/licenses/golang/LICENSE /usr/share/doc/golang/LICENSE; do
	if [ -f "$f" ]; then
		go_license=$f
		break
	fi
done
if [ -z "$go_license" ]; then
	echo "Go's LICENSE file isn't in $(go env GOROOT) or /usr/share/licenses/golang" >&2
	exit 1
fi

# The board's fonts are copied outside the bundler, so Vite doesn't list them: each one
# shipped needs its notice in web/src/board/FONTS-NOTICE.md.
for dir in web/dist/excalidraw/fonts/*/; do
	case $(basename "$dir") in
	Assistant | Cascadia | ComicShanns | Excalifont | Liberation | Lilita | Nunito | Virgil) ;;
	*)
		echo "the board ships the font $(basename "$dir") without a notice: add it to web/src/board/FONTS-NOTICE.md (and here)" >&2
		exit 1
		;;
	esac
done

# An npm package published without its licence's text has a heading with nothing under it:
# its notice must be in web/NPM-NOTICES.md, which lists them by name or scope (`@scope/*`).
bare=$(awk '
	/^## / { if (name) print name; name = /\(MIT\)$/ ? $2 : $2 " (not MIT)"; next }
	NF { name = "" }
	END { if (name) print name }' "$out")
missing=$(printf '%s\n' "$bare" | while read -r name rest; do
	[ -n "$name" ] || continue
	if [ -n "$rest" ] || ! grep -qF -e "| \`$name\`" -e "| \`${name%%/*}/*\`" web/NPM-NOTICES.md; then
		echo "  $name $rest"
	fi
done)
if [ -n "$missing" ]; then
	echo "these npm packages come without their licence's text: add their notices to web/NPM-NOTICES.md" >&2
	echo "$missing" >&2
	exit 1
fi

{
	printf '\n## Inside monaco-editor\n\nMonaco bundles these; its notices, as it ships them:\n'
	fence web/node_modules/monaco-editor/ThirdPartyNotices.txt

	printf '\n## npm packages without a licence file\n\n'
	sed -e '1d' web/NPM-NOTICES.md

	printf '\n## VS Code grammars and themes\n\n'
	sed -e '1d' -e '/^To update:/d' web/src/engines/vscode/NOTICE.md

	printf '\n## The drawing board'"'"'s fonts\n\n'
	sed -e '1d' web/src/board/FONTS-NOTICE.md

	printf '\n# Go\n\nThe binary is built with Go and these Go modules.\n'
	printf '\n## Go - %s (BSD-3-Clause)\n' "$(go env GOVERSION | cut -d- -f1)"
	fence "$go_license"

	go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' ./cmd/milli |
		sort -u |
		while read -r path version dir; do
			license=$(find "$dir" -maxdepth 1 -type f \( -iname 'licen[cs]e*' -o -iname 'copying*' \) | sort | head -n 1)
			if [ -z "$license" ]; then
				echo "no licence file in $path $version ($dir)" >&2
				exit 1
			fi
			printf '\n## %s - %s\n' "$path" "$version"
			fence "$license"
		done
} >>"$out"
