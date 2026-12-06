#!/bin/sh
# Renders Milli's icons from their SVG sources. Needs ImageMagick 7 with librsvg (magick).
#   assets/icons/milli.svg          -> assets/icons/milli-{48,64,128,256,512}.png (desktop, packages)
#   assets/icons/tray.svg           -> internal/tray/icons/tray-{running,stopped,error,busy}.png
# The SVGs come from scripts/make-logo.py. The tray icon is the mark in white; its cursor
# takes the state's colour (the same colours as the status dots in internal/tray/tray.go).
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
	sed "s/color=\"#3fb950\"/color=\"#$colour\"/" assets/icons/tray.svg >"$tmp/$name.svg"
	magick -background none -density 600 "$tmp/$name.svg" -resize 64x64 -depth 8 -strip "PNG32:internal/tray/icons/tray-$name.png"
done
echo "icons written"
