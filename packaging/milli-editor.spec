# Milli editor, built from source by Fedora COPR (https://copr.fedorainfracloud.org).
# The page is built with npm and embedded in the Go binary, so the build downloads the npm
# packages and Go modules: turn on "Enable internet access during builds" in the COPR
# project's settings. Builds on Fedora 44 and newer (and Rawhide), and on Amazon Linux 2023
# and 2027, with the distribution's own Go: go.mod's go line (1.26.0) is the oldest Go that
# can build Milli; keep it at or below the oldest supported release's golang, or that
# release can't build it.
#
# .copr/Makefile makes the source RPM from the checked-out commit, with the version from
# the git tag written into the copy of this file it packs.

# Go binaries carry no separate debug info worth packaging.
%global debug_package %{nil}

Name:           milli-editor
# Set by .copr/Makefile from git: the tag (packaging/version.sh), and the commit and its
# date for `milli about` (the source tarball has no git history).
Version:        0.0.0
%global milli_commit %{nil}
%global milli_date %{nil}
Release:        1%{?dist}
Summary:        A local code editor for writing and running code by hand

# Milli: MIT. Bundled: Inter font (OFL-1.1); devicon logos, Monaco, CodeMirror and xterm.js
# (MIT); Ace (BSD-3-Clause); the drawing board's packages (MIT, Apache-2.0, Zlib, 0BSD,
# CC0-1.0) and fonts (OFL-1.1, MIT); Go's gopher (CC-BY-4.0); Go and its modules (MIT,
# Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC). The same list is in .goreleaser.yaml. THIRD_PARTY.md lists the bundled assets; THIRD_PARTY_LICENSES.md
# (made by scripts/third-party-licenses.sh) has every bundled package's licence.
License:        MIT AND Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause AND ISC AND OFL-1.1 AND Zlib AND 0BSD AND CC0-1.0 AND CC-BY-4.0
URL:            https://github.com/walgaur/milli-editor
Source0:        %{name}.tar.gz

ExclusiveArch:  x86_64 aarch64
BuildRequires:  golang >= 1.26
# Node.js 24 by name: Fedora and Amazon Linux both package it as nodejs24 (node-24, npm-24),
# while plain "nodejs" is too old on Amazon Linux 2023. No %%if: the source RPM is made on
# Fedora, so it must ask for the same thing everywhere.
BuildRequires:  nodejs24
BuildRequires:  nodejs24-npm

# Up to v0.0.2 the package was called "milli": this one replaces it.
Obsoletes:      milli < 0.0.3
Provides:       milli = %{version}-%{release}

%description
A scratchpad for people who still write code: write a few lines, run them. Milli
runs on your machine and opens in your browser, with your choice of editor engine,
input and output beside the code, test cases, a terminal and git changes. Nothing
writes the code for you.

%prep
%autosetup -n %{name}

%build
# node and npm are Node.js 24's, whatever version plain "node" points at on the builder.
mkdir -p .node-bin
ln -sf %{_bindir}/node-24 .node-bin/node
ln -sf %{_bindir}/npm-24 .node-bin/npm
export PATH="$PWD/.node-bin:$PATH"
# The page (web/dist), embedded in the binary.
pushd web
npm ci --no-audit --no-fund
npm run build
popd

# The server, static like the release builds. -B gobuildid gives the binary the build id
# rpm checks for; Fedora's own Go only (go.mod's toolchain line, for CI and the GitHub
# releases, isn't downloaded).
export CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-mod=readonly
export GOPROXY=https://proxy.golang.org,direct
# Every bundled package's licence, added to the page before it's embedded (lists the Go
# modules, so after the Go settings above).
scripts/third-party-licenses.sh
# The page's files gzipped (the binary stays small; Milli sends them compressed).
scripts/compress-page.sh
# main.builtBy: `milli about` says "Fedora COPR". The flags go before the package: go reads
# everything after it as more packages.
go build -trimpath \
  -ldflags "-B gobuildid -s -w -X main.version=v%{version} -X main.commit=%{milli_commit} -X main.date=%{milli_date} -X main.builtBy=copr" \
  -o milli ./cmd/milli

%install
install -Dpm 0755 milli %{buildroot}%{_bindir}/milli

%check
%{buildroot}%{_bindir}/milli version

%files
%license LICENSE THIRD_PARTY.md web/dist/THIRD_PARTY_LICENSES.md
%doc README.md docs/guide.md
%{_bindir}/milli

%changelog
* Wed Dec 09 2026 Gaurav Aggarwal - 0.0.3-1
- Built by Fedora COPR. Changes in each version: the GitHub releases.
