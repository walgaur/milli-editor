#!/bin/sh
# Renders Milli's icons from their SVG sources. Needs ImageMagick 7 with librsvg (magick).
#   assets/icons/milli.svg          -> assets/icons/milli-{48,64,128,256,512}.png (desktop, packages)
#   the tray mark (below)           -> internal/tray/icons/tray-{running,stopped,error,busy}.png
# The tray icon is the mark in white; its text cursor takes the state's colour (the same
# colours as the status dots in internal/tray/tray.go).
set -eu
cd "$(dirname "$0")/.."
command -v magick >/dev/null || { echo "make-icons: needs ImageMagick 7 (magick)" >&2; exit 1; }

for size in 48 64 128 256 512; do
	magick -background none -density 600 assets/icons/milli.svg -resize "${size}x${size}" -depth 8 -strip "PNG32:assets/icons/milli-${size}.png"
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for state in running:3fb950 stopped:6e7681 error:f2615f busy:e3b341; do
	name=${state%%:*}
	colour=${state#*:}
	cat >"$tmp/$name.svg" <<SVG
<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="1 1.5 23 23" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <path d="M3.5 10v8M3.5 13a3 3 0 0 1 6 0v5M9.5 13a3 3 0 0 1 6 0v5" stroke="#ffffff" stroke-width="3"/>
  <path d="M20 6v13M18.3 6h3.4M18.3 19h3.4" stroke="#$colour" stroke-width="2.6"/>
</svg>
SVG
	magick -background none -density 600 "$tmp/$name.svg" -resize 64x64 -depth 8 -strip "PNG32:internal/tray/icons/tray-$name.png"
done
echo "icons written"
