VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X main.version=$(VERSION)
BIN     := bin/milli
# make dev's server: not 7070, where an installed Milli listens
PORT    ?= 7071
# goreleaser from PATH, else where `go install` puts it
GORELEASER ?= $(or $(shell command -v goreleaser),$(shell go env GOPATH)/bin/goreleaser)

# staticcheck's release (make lint builds it once with `go run`, then Go's cache has it)
STATICCHECK_VERSION := 2026.2.2

export CGO_ENABLED := 0

.PHONY: all build web go dev test test-short e2e e2e-quick lint fmt rules icons snapshot clean

all: build

## build: build the frontend, then a self-contained binary at bin/milli
build: web go

web: web/node_modules/.package-lock.json
	cd web && npm run build
	scripts/third-party-licenses.sh
	scripts/compress-page.sh

# The packages are installed again only when package-lock.json changed (npm writes this file).
web/node_modules/.package-lock.json: web/package-lock.json
	cd web && npm ci
	@touch $@

go:
	go build -trimpath -ldflags "$(LDFLAGS)" -o $(BIN) ./cmd/milli

## dev: Go API on :$(PORT) (rebuilt + restarted when .go files change) + Vite dev server on
## :5173 (hot reload, proxying /api to :$(PORT)). Open the link printed by the Go server once
## (sets the cookie), then use http://localhost:5173. Its settings, state and data are its
## own, in .dev/ (never your real ~/.config/milli), so an installed Milli runs beside it.
dev:
	@$(MAKE) --no-print-directory web/node_modules/.package-lock.json
	@trap 'kill 0' INT TERM EXIT; \
	scripts/dev-server.sh $(PORT) & \
	cd web && MILLI_DEV_PORT=$(PORT) npm run dev

## test: all Go tests (runner integration tests skip missing toolchains), frontend typecheck
## and unit tests
test:
	CGO_ENABLED=1 go test -race ./...
	cd web && npm run typecheck && npm test

## e2e: build, then drive the real milli in Chrome (web/e2e). Needs Google Chrome installed,
## or MILLI_E2E_BROWSER=/path/to/chromium. Report: web/e2e/.report.
## Close what keeps the machine busy first: tests that time things can fail.
e2e: build
	cd web && npm run e2e

## e2e-quick: the main parts only (each editor, saving, running, the terminal, the board): for
## package updates
e2e-quick: build
	cd web && npm run e2e -- --grep @quick

## test-short: the quick check while working: Go tests without the race detector, and
## without compiling and running real programs (-short)
test-short:
	go test -short ./...

# PORTABLE_PKGS: every Go package but the tray and what imports it (cli, cmd/milli).
PORTABLE_PKGS = $(shell go list ./... | grep -v -e /internal/tray -e /internal/cli -e /cmd/milli)

## lint: gofmt, go vet, staticcheck, golangci-lint (if installed), Biome and knip (unused
## files, exports and dependencies) for the frontend
lint:
	@test -z "$$(gofmt -l cmd internal web/embed.go)" || (gofmt -l cmd internal web/embed.go; exit 1)
	go vet ./...
	@# Linux-only code stays in *_linux.go files, with a stand-in elsewhere: everything builds
	@# for macOS too, but the tray (its library needs cgo there) and what imports it.
	GOOS=darwin go vet $(PORTABLE_PKGS)
	go run honnef.co/go/tools/cmd/staticcheck@$(STATICCHECK_VERSION) ./...
	@if command -v golangci-lint >/dev/null; then golangci-lint run ./...; else echo "golangci-lint not installed; skipped"; fi
	cd web && npm run lint

fmt:
	gofmt -w cmd internal web/embed.go
	cd web && npm run fmt

## rules: write the page's copies of the settings rules and types (web/src/state/settingsRules.gen.ts,
## web/src/api/settings.gen.ts) from internal/settings/rules.go and internal/api/settings.go, and the
## check of the page's other API types (web/src/api/shapes.gen.ts) from internal/api, and the list
## of languages (web/src/api/languages.gen.ts) from internal/language/definitions.go.
rules:
	go test ./internal/settings -run TestRulesFile -update
	go test ./internal/api -run TestShapesFile -update
	go test ./internal/language -run TestLanguagesFile -update

## icons: render the PNG icons (app sizes, tray states) from their SVG sources. Needs ImageMagick 7.
icons:
	scripts/make-icons.sh

## snapshot: a full local dry run of the GitHub release (binaries, .tar.gz, .rpm, .deb) into dist/,
## publishing nothing. Needs goreleaser: https://goreleaser.com/install/
snapshot:
	@test -x "$(GORELEASER)" || { echo "goreleaser not found: go install github.com/goreleaser/goreleaser/v2@latest"; exit 1; }
	$(GORELEASER) release --snapshot --clean

clean:
	rm -rf bin dist web/dist/assets web/dist/index.html
