#!/bin/sh
# Stores the built page's files gzipped (name.gz, replacing name), which keeps the milli
# binary small; the server sends them compressed as they are (internal/webui). Left as they
# are: index.html (read when Milli starts) and THIRD_PARTY_LICENSES.md (also shipped next to
# the binary). Run after the page is built and scripts/third-party-licenses.sh, from anywhere.
set -eu
cd "$(dirname "$0")/../web/dist"
find . -type f ! -name index.html ! -name THIRD_PARTY_LICENSES.md ! -name .gitkeep ! -name '*.gz' \
	-exec gzip -9 -n -f {} +
