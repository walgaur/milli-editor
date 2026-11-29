VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X main.version=$(VERSION)
BIN     := bin/milli
PORT    ?= 7070
TARGETS := linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64

export CGO_ENABLED := 0

.PHONY: all build web go dev test test-short lint fmt release clean

all: build

## build: build the frontend, then a self-contained binary at bin/milli
build: web go

web:
	cd web && npm ci && npm run build

go:
	go build -trimpath -ldflags "$(LDFLAGS)" -o $(BIN) ./cmd/milli

## dev: Go API on :$(PORT) (rebuilt + restarted when .go files change) + Vite dev server on
## :5173 (hot reload, proxying /api). Open the link printed by the Go server once (sets the
## cookie), then use http://localhost:5173
dev:
	@test -d web/node_modules || (cd web && npm ci)
	@trap 'kill 0' INT TERM EXIT; \
	scripts/dev-server.sh $(PORT) & \
	cd web && npm run dev

## test: all Go tests (runner integration tests skip missing toolchains) + frontend typecheck
test:
	CGO_ENABLED=1 go test -race ./...
	cd web && npm run typecheck

test-short:
	go test ./...

## lint: gofmt, go vet, golangci-lint (if installed)
lint:
	@test -z "$$(gofmt -l cmd internal web/embed.go)" || (gofmt -l cmd internal web/embed.go; exit 1)
	go vet ./...
	@if command -v golangci-lint >/dev/null; then golangci-lint run ./...; else echo "golangci-lint not installed; skipped"; fi

fmt:
	gofmt -w cmd internal web/embed.go

## release: cross-compile every target into bin/ (run `make web` first)
release:
	@for t in $(TARGETS); do \
		os=$${t%/*}; arch=$${t#*/}; ext=; [ $$os = windows ] && ext=.exe; \
		out=bin/milli-$(VERSION)-$$os-$$arch$$ext; \
		echo "building $$out"; \
		GOOS=$$os GOARCH=$$arch go build -trimpath -ldflags "$(LDFLAGS)" -o $$out ./cmd/milli || exit 1; \
	done

clean:
	rm -rf bin web/dist/assets web/dist/index.html
