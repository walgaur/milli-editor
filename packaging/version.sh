#!/bin/sh
# The RPM version of the checked-out commit, from the latest vX.Y.Z tag: "0.0.3" on the
# tag itself, "0.0.3^5.g1a2b3c4" five commits after it (sorts after 0.0.3, before 0.0.4).
# Pre-release tags (v0.0.4-rc.1) don't count: they're GitHub-only, and an RPM version can't
# have a "-".
set -eu
d=$(git describe --tags --long --match 'v[0-9]*' --exclude 'v*-*' 2>/dev/null) || d="v0.0.0-0-g$(git rev-parse --short HEAD)"
tag=${d%-*-g*}    # v0.0.3
rest=${d#"$tag"-} # 5-g1a2b3c4
count=${rest%%-*}
hash=${rest#*-}
version=${tag#v}
[ "$count" = 0 ] || version="$version^$count.$hash"
echo "$version"
