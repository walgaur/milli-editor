#!/bin/sh
# Compares how fast two builds are (web/e2e/speed.spec.ts), in turns: on a computer that's also
# doing other things, numbers from different moments say little. About a minute a build and
# round. The same build measured twice differs by up to a tenth, loading by up to a fifth.
#
#   scripts/speed.sh <build> [<other build>] [rounds]
#
# A build is a folder with its binary and its page, kept like this after `make build`:
#   mkdir -p ~/milli-before && cp -r bin/milli web/dist ~/milli-before/
set -eu
[ $# -gt 0 ] || { sed -n '2,10s/^# \{0,1\}//p' "$0"; exit 1; }
root=$(cd "$(dirname "$0")/.." && pwd)
one=$(cd "$1" && pwd)
two=
rounds=1
for arg in ${2+"$2"} ${3+"$3"}; do
	if [ -d "$arg" ]; then two=$(cd "$arg" && pwd); else rounds=$arg; fi
done
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
measure() {
	MILLI_SPEED="$2" MILLI_E2E_BIN="$1/milli" MILLI_E2E_WEB_DIR="$1/dist" \
		npx playwright test speed --workers=1 --reporter=line --output="$out/results" >"$out/log" 2>&1 ||
		{ cat "$out/log"; exit 1; }
}
cd "$root/web"
i=0
while [ "$i" -lt "$rounds" ]; do
	i=$((i + 1))
	echo "round $i of $rounds" >&2
	measure "$one" "$out/one"
	[ -z "$two" ] || measure "$two" "$out/two"
done
node - "$out/one" ${two:+"$out/two"} <<'JS'
const fs = require('node:fs');
const middle = (all) => all.sort((a, b) => a - b)[Math.floor(all.length / 2)];
const builds = process.argv.slice(2).map((file) => {
  const rows = new Map();
  for (const line of fs.readFileSync(file, 'utf8').trim().split('\n')) {
    const [what, value, unit] = line.split('\t');
    const row = rows.get(what) ?? { unit, all: [] };
    row.all.push(Number(value));
    rows.set(what, row);
  }
  return rows;
});
for (const [what, { unit }] of builds[0]) {
  const values = builds.map((rows) => middle(rows.get(what)?.all ?? [Number.NaN]).toFixed(1).padStart(8));
  console.log(`${what.padEnd(56)}${values.join('')} ${unit}`);
}
JS
