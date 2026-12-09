# Fedora COPR's "make srpm" step: packs the checked-out commit into the tarball the spec
# names and builds the source RPM; COPR then builds the RPMs from it. COPR runs, as root
# in a fresh Fedora container:
#   make -f .copr/Makefile srpm outdir=<where the SRPM goes> spec=<the spec file>

spec ?= packaging/milli-editor.spec
outdir ?= $(CURDIR)

# COPR's checkout belongs to another user: let git read it (for these commands only, no
# config file is changed).
export GIT_CONFIG_COUNT := 1
export GIT_CONFIG_KEY_0 := safe.directory
export GIT_CONFIG_VALUE_0 := $(CURDIR)

.PHONY: srpm
srpm:
	command -v git >/dev/null || dnf -y install git-core
	command -v rpmbuild >/dev/null || dnf -y install rpm-build
	git archive --format=tar.gz --prefix=milli-editor/ -o "$(outdir)/milli-editor.tar.gz" HEAD
	# The version, commit and date go into the spec itself: a --define isn't kept in the
	# source RPM, and COPR builds the RPMs from that.
	sed -e "s/^Version:.*/Version:        $$(sh packaging/version.sh)/" \
		-e "s/^%global milli_commit .*/%global milli_commit $$(git rev-parse --short HEAD)/" \
		-e "s/^%global milli_date .*/%global milli_date $$(git log -1 --format=%cs)/" \
		"$(spec)" > "$(outdir)/milli-editor.spec"
	rpmbuild -bs "$(outdir)/milli-editor.spec" \
		--define "_sourcedir $(outdir)" \
		--define "_srcrpmdir $(outdir)"
