# How Milli works

This is a map of Milli for contributors: what runs, which package does what, how the page is put together, and how a request, a run or a terminal travels through the code. For building, testing and releasing, see [development.md](development.md).

## The big picture

Milli is one Go program, `milli`, and one web page written in TypeScript (`web/`). The page is built by Vite and embedded in the binary.

```
 browser tab (the page)  ──HTTP + one SSE stream──▶  milli serve  ──▶  compilers, the user's programs
                         ──WebSocket per terminal─▶      │        ──▶  shells on pseudo-terminals
                                                         │
 milli tray (optional) ──── lock file + HTTP ────────────┘
```

- **`milli serve`** (also plain `milli`) is the server. There is one per user. It listens on `127.0.0.1:7070` by default, serves the page and the API, runs programs, and owns the terminals. It can run in a terminal or as a systemd user service (`milli service install`).
- **The page** is the editor. It loads its data over the API, gets everything that happens (run output, file changes, git status, system usage) on a single event stream, and talks to each terminal over a WebSocket.
- **`milli tray`** is optional. It puts an icon in the desktop's top bar. It finds the server through its lock file and talks to it over the same API.
- **Other commands** (`setup`, `url`, `config`, `password`, `signout`, `lang`, `service`) read the same files in `~/.config/milli` (and `~/.local/state/milli`) and never need the server to be running. `setup` and `config set` restart a running server when where it listens changes (SIGUSR1).

Milli is Linux-only.

## Packages

All Go code is under `internal/`. Packages are layered: each one imports only packages below it, and nothing below `server` knows about HTTP. The main ones (`cli` also imports the rest, to wire them together):

```mermaid
flowchart TD
  cli --> server & tray & webui & instance & service & auth
  server --> runner & workspace & settings & terminal & git & testcases & auth & address
  auth --> settings
  tray --> instance & service & settings & process & address & fsutil
  instance --> settings & address
  service --> fsutil
  runner --> process & toolchain & language & pubsub & fsutil
  terminal --> process
  toolchain --> language
  sysinfo --> pubsub
  workspace --> testcases & fsutil
  settings --> address & fsutil & tomldoc
  git --> fsutil
  testcases --> fsutil & tomldoc
```

`api` (the JSON shapes) is imported almost everywhere and imports nothing.

| Layer | Package | What it does |
|---|---|---|
| Entry | `cmd/milli` | `main`: calls `cli.Execute`. |
| | `cli` | The cobra commands. `serve.go` starts Milli in stages; `build.go` makes every part and wires them together. |
| Edges | `server` | The HTTP API and the page. Handlers are thin: decode, call a service, answer. |
| | `webui` | Serves the built page (embedded, or from `--web-dir`), its files stored gzipped and sent that way. |
| | `tray` | The top-bar icon and the controller that drives Milli for it. |
| | `instance` | One Milli per user: `milli.lock` and where the running one listens. |
| | `service` | The systemd user unit. As the service starts, it brings the unit up to date with this version (and restarts once if it must run differently), moving lines of the user's own to a drop-in and naming the ones it replaced. |
| | `update` | Notices when the milli program file is replaced (an upgrade), so the server and the tray restart as the new version. |
| | `about` | What Milli is, who made it and how this copy was built (`milli about`, `GET /about`). |
| | `auth` | Signing in: the password's hash, the one signed-in session and taking it over. |
| Domain | `runner` | A run from start to finish: work folder, compile, run, test cases, events. |
| | `process` | Runs a program as a process tree with a memory limit (a cgroup per run, or `/proc` polling). |
| | `toolchain` | Finds compilers and interpreters and their versions; the language list the page shows. |
| | `language` | The language definitions (extensions, how each is built and run). Touches nothing on disk. |
| | `workspace` | The open folder: path checks, file operations, temporary files, the file watcher, the drawing board's file. |
| | `testcases` | Each file's test cases: in the open folder (`.milli/tests/<file>.toml`), or for the temporary files in `~/.local/share/milli/cases`. |
| | `git` | Which files changed since the last commit; a file's committed version. |
| | `terminal` | Shells on pseudo-terminals, and their WebSocket protocol. |
| | `settings` | The files in `~/.config/milli` (config, token, settings, the login) and `~/.local/state/milli` (state, each folder's file, the session). Also the settings rules. |
| | `sysinfo` | CPU, memory and folder-size samples for the status bar. |
| | `fonts` | The installed fonts, for the font pickers. |
| Foundations | `api` | The contract with the page: request, response and event types. No logic. |
| | `pubsub` | `Latest[T]`: the latest value to every subscriber; the producer runs only while someone listens. |
| | `tomldoc` | The format number of `settings.toml`, `state.toml` and the test case files, reading them value by value (a bad one keeps its default), and the test that a key change bumps the format. |
| | `fsutil` | Atomic file writes, copies, binary-file detection, and whether a folder is private to this user. |
| | `address` | Listening, local-address checks, the links printed for the user. |

Every package starts with a doc comment that says what it does and how its files are split. Read that first.

## The page

Plain TypeScript, without a framework (`web/src`); Excalidraw alone brings React, and only once the board is shown. What belongs where, from the bottom up:

| Folder | What's in it | Uses |
|---|---|---|
| `util/` | Small things without a store: `h()` makes elements, `keyed.ts` keeps lists in place, `floating.ts` and `modal.ts` open menus and dialogs, `motion.ts` moves things | types |
| `api/` | The requests (`client.ts`) and the JSON types, written from Go's by `make rules` | nothing |
| `engines/` | Monaco, CodeMirror and Ace behind one interface (`engine.ts`), each loaded when it's picked | `util`, types |
| `dock/` (rules) | Where every tab is and what moving one does: `layout.ts`, `moves.ts`, `aim.ts`, `windows.ts`, `presets.ts`, `saved.ts`, `panels.ts`. Pure functions: a layout in, a new one out. Nothing of the page, so they're tested without a browser, also with thousands of random moves | nothing |
| `state/` | The store (`appState.ts`) and everything that changes it: open files, saves, runs, test cases, terminals, settings. Never imports `components/` | `api`, `dock` (rules) |
| `components/`, `dock/` (drawing) | What's on screen. Each part draws itself from the store with `store.select(what, show)`, which calls `show` at once and whenever `what` changes | everything |

**Panes and tabs.** Everything you can move is a tab in a pane: a file (`f7`, a second view `f7~2`, its changes `f7^`), a panel (`:input`) or a terminal (`:term3`). The layout (`Dock` in `dock/moves.ts`) is a tree of splits with panes as its leaves, plus the drop-down and the floating windows.

- Only `state/dock.ts` changes it, in three steps: a rule from `dock/moves.ts` makes the new layout, `tidy()` puts it in order (every tab in one pane, the keyboard in a pane that can be seen), and `commit()` puts it in the store together with the current file, and saves it.
- `dock/view.ts` draws it: each pane gets its left, top, width and height. Elements never move in the page, so editors, scrolling and programs go on undisturbed. `row.ts` is a pane's row of tabs, `drag.ts` the dragging, `motion.ts` how panes and tabs glide to where they already are.
- **The current file** (`activePath`) is the one whose tab was in front last in the code pane used last. Run runs it, and the run panels, the top bar and the status bar are about it. What means "on screen" instead asks `isVisible()`.

**Panels** are parts (`components/part.ts`): an element, `focus()`, and `shown()` for what should load or draw only while it can be seen. They're made the first time they're shown, and then kept. Code is one `codePane.ts` for each pane, each with an editor view of its own; an open file's text and undo history are shared by its views (`state/documents.ts`).

**Actions.** Everything a shortcut can do is one entry in `actions.ts`: its name, icon, search words, default shortcut, when it's offered, and what it does. The keyboard (`state/keybindings.ts`), the command bar, Settings → Keyboard, the top bar and the menus all read that list. `main.ts` hands it to `state/actionRegistry.ts`, where the components look it up: `actions.ts` uses the components, so they can't import it.

**What's remembered.** The layout is one piece of JSON that only the page understands (`state.toml`'s `layout`), with a layout for small and one for big windows; the server just keeps it, so a new value in it needs nothing there. Which pane shows which file belongs to the folder (`panes` beside its open files). A narrow window's one column is made from the wide layout, and kept only so that a reload doesn't change it.

**Motion.** A change is made at once; `util/motion.ts` and `dock/motion.ts` then show it coming from where things were. `data-still` on the page stops all of it (the setting, or the system's). Anything that follows the pointer goes through `commitStill()`.

## Starting and stopping

`cli/serve.go` runs these steps in order:

1. **Set up?** `login.toml` must exist (`milli setup`: a password, or none on purpose); otherwise Milli stops and says to run it.
2. **Where to listen**: flags over `config.toml`, then the defaults (`listenAddress`). Milli never picks a port by itself; a busy port is an error that suggests a free one.
3. **Claim**: take `milli.lock` (a second Milli is told where the first one is), take the port, then record the PID and address in the lock file for `milli url` and the tray (`claim`).
4. **Build** every part (`build.go`): runner, watcher, workspace, test cases, git tracker, terminals, samplers, and finally the `server.Server` with all of them in its `Config`.
5. **Serve** until the context ends.

One signal context covers every command (`cli/root.go`). Ctrl+C, SIGTERM (how systemd stops the service) or SIGHUP (its terminal was closed; not with `nohup`) cancels it, and Milli shuts down in this order:

1. The HTTP server stops taking requests.
2. Runs are cancelled. Terminals are hung up, and after 1 s (`shutdownWait`, for all of them together) every process left in their sessions is killed.
3. The server waits up to 2 s for the runs to be gone.
4. The parts are closed in reverse order: the git tracker, then the workspace (it deletes the temporary files), then the watcher.

A second Ctrl+C ends Milli at once.

**Restarting as a new version.** A package upgrade replaces `/usr/bin/milli`, but a running program keeps running the old version, and the package doesn't know Milli's own user service or the tray. So both watch their program file (`update.Watch`, every 5 s). When it's replaced, the tray restarts at once. The server waits until no program is running (no run, and nothing in a terminal's foreground: a build, or the `dnf upgrade` itself, would be cut off), shuts down as above, and then runs the new version in the same process (`cli/restart.go`, `update.Restart`). Because the process id stays the same, systemd sees nothing, the cgroup scope is kept, and the temporary files are taken over (`workspace.ownTemporary`), not deleted (their cleaner, below, keeps waiting). Terminals closed this way don't send "exit": the page gives each pane a new shell in its folder. The page itself is out of date once the server serves another `index.html` (its ETag, a hash naming every bundle file, works for source builds too); it checks when its event stream comes back and when it's shown again, and when a part it loads later is gone (`vite:preloadError`). It then saves what's waiting and reloads itself, or, with an unsaved edit, offers the reload (`state/pageVersion.ts`). If such a part can't be loaded while the same page is served, or Milli can't be reached, nothing reloads: the part says so and is loaded again once Milli answers (`partFailed`).

**After a crash.** A crash or `kill -9` leaves Milli no chance to delete the temporary files, and it may never be started again. So their folder gets a cleaner when it's made (`cli/cleaner.go`): a small process, Milli's own program re-run, that waits for Milli to end and then deletes the folder and what's kept elsewhere about it (test cases, open tabs, STDIN texts). It's in a session of its own, so closing the terminal doesn't end it. It also keeps the folder locked (`flock`), so systemd's cleaner of `/tmp`, which deletes what wasn't used for 10 days, skips it; the runner locks the runs folder for the same reason. If the cleaner was killed too (systemd ends a crashed service's other processes), the next start deletes what's left.

**Restarting with new settings.** `milli setup` and `milli config set` send the running server SIGUSR1 (`restartRunning`) when where it listens changed. Before saving, they try to listen on the new address (`cli/move.go`): one that can't be used is refused, since the restarted Milli would end there. The lock file says which parts of the address came from `milli serve`'s flags; those still decide after a restart, so a change they override doesn't cause one. The server catches it from the first thing it does (`listenForRestart`), so one sent while it's still starting isn't lost. It restarts the same way at once, without waiting for programs to end, and `restartRunning` waits for the lock file to show the new start (`Info.Started`). SIGHUP isn't used: closing the terminal Milli runs in sends it, and that stops Milli.

## A request's path

`server/routes.go` lists every route in one place. A request passes through these layers, outermost first:

1. `securityHeaders`: `nosniff`, no framing, no referrer, the Content-Security-Policy (only Milli's own scripts), and over HTTPS `Strict-Transport-Security`.
2. `onlyMe`: unless Milli has a public URL (a reverse proxy in front, usually running as its own user), a connection from this machine (from a loopback address or one of the machine's own addresses) is accepted only when the user running Milli opened it, with or without a password. Linux lists each TCP socket's owner in `/proc/net/tcp`; `address.PeerUID` finds the client's socket there, once per connection (`withPeerInfo`). If it can't tell, the request is refused.
3. `checkHost`: without a password, the `Host` must be `localhost` or an IP address, and a public URL isn't allowed at all (a domain needs a password). This blocks DNS rebinding (another site's name pointed at this machine, whose page could otherwise sign in). With a password, any `Host` is fine.
4. `checkOrigin`: a request with an `Origin` must come from the page's own address. One without it to the API (an image on a page at another port of `localhost`, which gets the cookie too) is refused when the browser says it comes from elsewhere (`Sec-Fetch-Site`).
5. `/api/v1/session` and `/session/takeover` (signing in, `handlers_session.go`) answer without a session.
6. The rest of `/api/`:
   1. `requireAuth`: the session cookie (`__Host-milli_session` over HTTPS, `milli_session` over plain HTTP), or the token cookie (`milli_token`) only for what the tray does (`GET /runs`, `POST /run/{id}/stop`) straight from this machine (`trayRequest`). A request with the session runs within the session's context, so it ends (event stream, terminal) when the session does.
   2. `requireEditor`: changes are accepted only from the page that has the editor (see below).
   3. The route.

   Everything else goes to `webui`.

Handlers are built from two helpers in `respond.go`:

- `answer(fn)` for GETs;
- `withBody(limit, fn)` for requests with a JSON body. It enforces the size limit, rejects unknown fields and a second JSON value, and answers 413 when the body is too large.

Slow clients: headers must arrive within 10 s, a body within 2 minutes, whether a handler reads it or not (`limitBodyTime`), and a connection idle between requests closes after 2 minutes. There's no limit on a whole request, as terminals and the event stream stay open for hours.

Domain errors become HTTP statuses through one table in `errors.go`. When a package gains a sentinel error, add it there.

Every API error is JSON (`{"error": {"code": …, "message": …}}`), including the router's own answers: a known path with the wrong method gets 405 with an `Allow` header, an unknown path 404, and a terminal connection that isn't a WebSocket 426.

## The page's event stream

Browsers allow only 6 connections to an `http://` server, shared by every tab. So each page opens one Server-Sent Events stream, `GET /api/v1/events?client=<id>&system=0|1`, and everything arrives on it. System usage is switched on and off on the open stream (`POST /pages/{id}/system`: a hidden page doesn't need it); reopening it would lose the file changes made meanwhile, which aren't kept for a page. A dropped stream is opened again after 1 s (`retry:`); gone for 2 s, the status bar says Disconnected.

A connection can also die without a word: a laptop goes to sleep, Wi-Fi is gone. Each side notices by itself. The server sends a `ping` event every 20 s, and Linux closes a connection whose other end confirms nothing for 30 s (`dropSilent`, `TCP_USER_TIMEOUT`), so a dead one is noticed within a minute. Behind a reverse proxy, the proxy has to notice first. The page opens its stream and its terminals again when it has heard nothing for 50 s (`checkSilence` in `state/pageEvents.ts`).

| Event | Sent to | What |
|---|---|---|
| `fs` | every page | A file was created, changed or deleted. `resync` means too much changed at once: reload the tree. |
| `runs` | every page | The runs in progress, with their CPU and memory. |
| `git` | every page | Which files differ from the last commit. |
| `system` | pages that asked | CPU, memory, folder size. |
| `run` | the page that started the run | Its run's events: `started`, `phase`, `output`, `caseStart`, `caseResult`, `result`. |
| `taken`, `handoff` | one page | The editor was taken over; unsaved edits are waiting to be collected. |

The per-page events (`run`, `taken`, `handoff`) go through `server/pages.go`. Each page has a queue, and events wait there while its stream reconnects. A page has one stream at a time: a newer one replaces the older, which the server may not know is dead yet. Events taken for a stream that then broke are put back at the front. A slow page loses run *output* once its queue passes 32 MiB, but never a `result`, which then says that some is missing. A page whose stream stays away for 5 s is treated as gone, and its runs stop.

**The editor lease** (`server/editor.go`): Milli is open in one place at a time. A page claims the editor (`POST /pages/{id}/claim`), and other pages get 409 `open_elsewhere` on any change. Taking over tells the old page (`taken`). The old page then leaves its unsaved edits (`POST /pages/{id}/handoff`), and the new page collects them. Handoffs expire after 10 minutes.

## The life of a run

1. The page posts `POST /run/start` with the file, its text, test cases, input mode and its client id. `server/handlers_run.go` calls `runner.Start`, which registers the run before returning its id. A stop or a line of input sent right away therefore always finds the run.
2. **Admission** (`runner/runs.go`): one run per tab (`MaxRunsPerClient`) and 20 in total (`MaxRuns`).
3. **Work folder** (`runner/workdir.go`): the file alone, in a fresh folder under `$TMPDIR/milli-runs-<uid>/`. That folder is private to the user and cleaned afterwards and at startup, also of folders the program closed to everybody (`removeFolder`).
4. **Toolchain** (`toolchain`): the compiler or interpreter the user picked, or the newest one found. Version probes are run with a timeout, and their output is capped.
5. **Build** (`runner/steps.go`): the language's build steps, once for all the test cases (or the kept build of the same code), under a 2 GB memory cap. Compiler output is streamed, with a cut-off note after 1 MB.
6. **Run**: once, or once per test case. Of several test cases, each gets a new folder with a copy of the source and the build (`caseFolders`), so none sees what another wrote. It runs under the user's memory and output limits, with input from the console (`POST /run/{id}/stdin`) or from the test case.
7. **Events**: every step reports to an `Observer` (`runner/observer.go`). `eventObserver` turns those reports into `api.RunEvent`s, and the server publishes each one to the page as a `run` event. Paths of the work folder are removed from the output.
8. **Result**: one `result` event with the status (`success`, `compile_error`, `runtime_error`, `memory_limit_exceeded`, …), the exit code, time and peak memory.

`runner.Feed` (on `pubsub.Latest`) samples the runs in progress for the `runs` event and for the tray's `GET /runs`.

### Memory limits and killing (`internal/process`)

Each run is a process tree that can be measured, limited and killed as a whole. The way this is done is chosen once at startup, and the log says which:

- **cgroup v2** (preferred). Milli gets a cgroup it may manage. Run in a terminal, it asks systemd's user manager for a scope, `milli-<pid>.scope`. As the service, it uses the service's own cgroup, because the unit has `Delegate=yes`. Milli moves itself into a `server/` leaf, and each run gets `run-N`:
  - `memory.max` set to the limit, `memory.swap.max` set to 0, and `memory.oom.group` set to 1;
  - `pids.max` set to half of what Milli's own cgroup allows (8192 if it has no limit), so a run that starts processes or threads without end can't leave Milli without any;
  - the process starts directly inside the cgroup (`CLONE_INTO_CGROUP`);
  - a limit hit is read from `memory.events`, and `cgroup.kill` ends every process of the run, even ones that left its process group.

  Nothing is polled.
- **Process group** (fallback). The run is a process group. Milli walks only the run's own processes through `/proc/<pid>/task/*/children`, polling every 10–250 ms depending on how close the run is to its limit, and scans the whole group every 2 s for processes that left the tree. What processes share after a fork is counted once (`smaps_rollup`), looked at only when the plain sum is over the limit. The helper that measures the program adopts processes whose parent ended (`PR_SET_CHILD_SUBREAPER`), so a detached one is still counted, and is killed when the run ends. Files written to a temporary folder in memory (tmpfs) aren't counted, as they are with cgroups.

Either way, the run's top process gets `Pdeathsig=SIGKILL`: it ends with Milli, even when Milli is killed (`kill -9`). Processes it started itself can then stay behind; in every normal end, Milli stops them too.

A run isn't a sandbox. It's the user's own code with the user's own rights: it can read and write their files and use the network, and a program that sets out to can change its own cgroup's limits or leave it. Nothing limits what it writes to disk but the time limit.

## Terminals (`internal/terminal`)

`POST /terminals` starts a shell on a new pseudo-terminal, in its own session. Up to 10 can run at once. A shell that exits within 50 ms (a wrong shell setting) is reported as an error with the first line it printed, and no tab is made for it (`endedAtOnce`). One that takes a little longer is replaced once at most: a terminal that's gone normally means Milli restarted.

`GET /terminals/{id}/connect` upgrades to a WebSocket:

- Binary messages carry terminal data both ways.
- Text messages are JSON: `resize` and `ack` from the page; `info` (the program running and its folder) and `exit` from Milli.

Milli stops reading the terminal while more than 2 MiB of output is unacknowledged, so a flood such as `yes` can't swamp the page. A page that acknowledges nothing for 10 s (`silentFor`: its computer sleeps, say) is disconnected, so the program goes on as it does without a page; the page connects again by itself. A hidden browser tab draws too slowly to keep up (its timers are held back), so once it's far behind, the page skips new output but still acknowledges it, and gets the recent output again when it's seen (`HIDDEN_BEHIND_BYTES` in `terminal/view.ts`). Input waits in a queue of its own (`inputLoop`, up to 16 MiB), so a paste into a program that isn't reading doesn't hold up the acknowledgements. The page sends a large paste in pieces of 64 KiB. The last 1 MiB of output is replayed when a page attaches. Only one page is attached at a time; a second one takes over, and the first gets close code 4001.

## Files on disk

| Where | What | Package |
|---|---|---|
| `~/.config/milli/config.toml` | Port, host, public URL. Edited with `milli setup` or `milli config`. | `settings` |
| `~/.config/milli/login.toml` | The password's hash (or `no_password`), the last "sign everyone out" mark. Written only by the CLI; Milli doesn't start without it. | `settings`, `auth` |
| `~/.config/milli/settings.toml` | Every setting in the page's Settings. Can also be edited by hand. | `settings` |
| `~/.local/state/milli/state.toml` | What Milli remembers, but the folders' parts: last folder, recent folders, layout, the timer, the terminal. Not rewritten by a folder's change. | `settings` |
| `~/.local/state/milli/folders/*.toml` | One per recent folder (named by a hash of its path; one for the temporary files): its recent files (Quick Open), open folders in Files, open files and their STDIN texts. A change in a folder writes only its file. | `settings` |
| `~/.local/state/milli/session.toml` | The signed-in session (its id's hash), how the last one ended. Written only by the server. | `settings`, `auth` |
| (older versions) | `state.toml`, `stdin/` and `session.toml` were in `~/.config/milli`; `settings.NewStore` moves them once (`legacy.go`). | `settings` |
| `~/.config/milli/token` | The tray's access token, accepted only for its two requests from this machine. | `settings` |
| `~/.config/milli/milli.lock`, `tray.lock` | One server and one tray per user. Locked with `flock`, so a lock dies with its process. | `instance` |
| `<open folder>/.milli/tests/` | The folder's test cases, one TOML file per source file at the same path (`src/a.cpp` → `src/a.cpp.toml`). Hidden in the file tree and quick open; created by the first saved case, removed with the last. | `testcases` |
| `<open folder>/.milli/board.excalidraw` | The folder's drawing board, an Excalidraw scene in JSON (`GET`/`PUT /board`). Written only when it changed, and only if it's still the version the page read, in the folder it read it from. | `workspace` |
| `~/.local/share/milli/cases/` | The temporary files' test cases, one JSON file per source file (named by a hash of its path). Cases an earlier Milli kept here for files in a folder move into the folder when first read. | `testcases` |
| `~/.local/state/milli/serve.log`, `serve.log.1` | The log of a Milli started by the tray, and of the one before. | `tray` |
| `~/.cache/milli/builds/` | The last builds of compiled programs (`runner/buildcache.go`). | `runner` |
| `~/.config/systemd/user/milli.service`, `milli.service.d/50-kept-from-unit.conf` | The service's unit, and lines of the user's own moved out of it. | `service` |
| `~/.config/autostart/milli-tray.desktop` | Starts the tray at login. | `tray` |
| `$TMPDIR/milli-runs-<uid>/` | Run work folders. | `runner` |
| `$TMPDIR/milli-temp-…/` | The temporary files used when no folder is open. Deleted when Milli ends, by its cleaner if it crashed (see "After a crash"); whatever is left even then, at the next start. | `workspace` |

Saves and Milli's own files go through `fsutil.WriteFile` (or `WriteFileIn`, `WriteThrough`): a temporary file, fsync, then rename. A crash or a full disk therefore never leaves a half-written file. One exception, on purpose: a file with hard links is written in place, since a rename would cut it off from them.

## Settings

`settings.toml` is the `api.Settings` struct written as TOML; the `comment` tags become the comments in the file.

The rules for each setting (range, choices, list limits, defaults) are written once, in `internal/settings/rules.go`:

- `Validate` and `Normalize` are derived from them. Every setting has one rule, with its path in the document ("editor.fontSize") and its kind: number, choice, text, on/off, or special (a list or map with its own checks). Normalize clamps numbers, falls back to the default for an unknown choice, and filters lists, so a hand edit is never fatal.
- `make rules` writes the page's copies: the rules and defaults (`web/src/state/settingsRules.gen.ts`), and the types (`web/src/api/types.gen.ts`). A Go test fails when either file is stale.

Each read of the settings carries a `version` (a hash of the file). A save with an outdated version gets 409. The page then reloads the settings and applies its unsaved changes again, so a hand edit to `settings.toml` is never overwritten by an older copy in the page.

## Security model

- Milli listens on `127.0.0.1` unless `--host` says otherwise. There, and on `0.0.0.0`, it takes `::1` too, the other address of `localhost` (`address.Listen`): another account that listened there would get the browser when it opens `localhost`, and its page would pass for Milli's. If `::1` is taken, Milli doesn't start. When it can be reached over plain HTTP, it warns at startup.
- **Every browser signs in** (`milli setup` decides how): with the password (PBKDF2-SHA256, 600,000 rounds; at most 2 checks at once, and after 5 wrong ones an address waits 1 s, 2 s, 4 s… up to 5 minutes before the next; a try counts as wrong until it's found right, so many at once gain nothing, and IPv6 addresses count by their /64: `auth/limit.go`, answered 429 with `Retry-After`); or, set up without a password, by pressing Sign in. HTTPS is up to whoever runs Milli (a reverse proxy in front); sign-in works without it.
- **From this machine, only the user who runs Milli gets in** (`onlyMe`), with or without a password: other accounts (another login, a service, a container that runs as another user on the host's network) are refused. A sandbox or container with network access that runs as the same user (a Flatpak app) isn't told apart from that user; a password keeps it out. Without a password that's the only proof; with one, it makes a stolen cookie useless from another account (browsers send a host's cookies to all its ports, so a server another user runs on `localhost:8080` gets Milli's). The exception is a public URL: a reverse proxy runs as its own user. A public URL needs a password: setup asks for one, `config set public-url` and `password set` refuse to leave it without, and `serve` won't start so; over HTTPS its cookie stays with that address. Left open: with a public URL, also opening Milli over plain `http://localhost` on a machine shared with other accounts. Listening on every network without a password is allowed, with a warning.
- **One session at a time.** A sign-in while another session is alive (a page has it open, closed it less than a minute ago, or lost its connection and may come back) gets a ticket instead (256 random bits, one minute, voided by any change to `login.toml`); `POST /session/takeover` with it ends the other session and starts this one. The session ends a minute after its last page was closed (the page says so: `POST /pages/{id}/close`); if the page's connection just dropped, or the browser crashed, after the sign-out time (30 minutes without a password), so unsaved text survives an outage (`Sessions.Attach`, `PageClosed`). It also ends with a password when unused for the sign-out time, on Log out, or when the CLI signs everyone out (`login.toml`'s mark, which every password change sets). The page reloads when it's signed out, so nothing of the code stays in that browser.
- **The session id** (256 random bits) is only in the browser's cookie (`HttpOnly`, `SameSite=Strict`, no expiry; over HTTPS — directly or `X-Forwarded-Proto: https` — it's `Secure` and named `__Host-milli_session`, otherwise `milli_session`); `session.toml` keeps its SHA-256. A sign-in is refused if `login.toml` changed while its password was being checked, so one checked against an old password can't outlive `milli password set`. The session notes which sign-out mark `login.toml` had when it started, and ends when there's another, so `milli signout` works whatever the computer's clock did meanwhile. Over HTTPS, a change or a terminal must come from an `https://` page. Nothing about signing in can be changed from the page. `TestEveryRouteNeedsSignIn` checks every route in `routes.go` refuses without a session.
- **The token** is never in a link and works only for the tray's two requests made straight from this machine (no forwarding headers).
- **The terminal** works in a browser on another machine (a non-loopback address, or through a proxy: forwarding headers) only when Settings allows it.
- The Content-Security-Policy lets the page run only its own scripts (no inline script, no eval; WebAssembly is allowed for the themes' syntax engine), so text shown by mistake as HTML can't run.
- Without a password, the `Host` header must be `localhost` or an IP address, which blocks DNS rebinding. A request with an `Origin` must come from the page's own address.
- Paths from the page are relative to the open folder. Absolute paths, `..`, and symlinks that lead outside the folder are rejected. Test case files are read and written only through an `os.Root` opened on `.milli` (which must be a real folder, not a link), so links in a cloned repo's `.milli` can't lead Milli to write or delete anywhere else. Milli reads and writes only regular files, in the folder and in `.milli` alike: opening a named pipe would wait for ever for its other end.
- Opening a folder never makes git run commands from it: git's `fsmonitor` is turned off, repository-defined filters are disabled (a repository where that can't be done shows no git changes), missing objects are never fetched, and a git folder stored among a repository's files isn't used.
- Run work folders are private to the user. So are the temporary files' folders; after a restart in place, Milli takes its folder back only if it's a real folder owned by the user and closed to others (process ids are public, so another user could plant one).
- Milli never runs as root: every command but `version` and `about` refuses to start as root (`cli/root.go`). The only password it handles is its own sign-in's, kept as a hash.

## How to add…

- **An endpoint:**
  1. Add the types to `internal/api`, with doc comments, and run `make rules`: the page gets them (`web/src/api/types.gen.ts`). `internal/api/doc.go` says how to write what may be missing, and words from a fixed list.
  2. Write a handler in the matching `server/handlers_*.go`, with `answer` or `withBody`.
  3. Add one line to `routes.go`.
  4. Add a function in `web/src/api/client.ts`, with its request body checked against its type (`satisfies`).
  5. If the handler returns a new error, map it in `server/errors.go`. A new error code is a constant in `internal/api/errors.go`; `make rules` gives it to the page.
- **A setting:**
  1. Add the field to `api.Settings`, with a doc comment and a `comment` tag (the comment in `settings.toml`).
  2. Add its rule to `rules` in `settings/rules.go`, and its default to `Defaults` unless it's the zero value.
  3. Run `make rules`: the page gets its type, its rule and its default. (A choice with a type of its own on the page is listed in `choices` in `internal/api/types_gen_test.go`.)
  4. Add its entry to `SETTINGS` in `web/src/components/settings/catalog.ts` (which setting, which tab, label, hint, search words). Its tab's Reset then resets it.
  5. Place it in its tab in `settings/view.ts`, and in the command bar (`commandBar/items.ts`) if it belongs there.

  Tests fail when a step is missed: a field without a rule (`TestRulesCoverEverySetting`), stale generated files (`TestRulesFile`, `TestTypesFile`), a setting without a catalog entry (`catalog.test.ts`), and the page putting settings right differently from the server (`settingsDefaults.test.ts`).
- **An action:** one entry in `APP_ACTIONS` in `web/src/actions.ts` (or `EDITOR_ACTIONS` for what an engine does by itself; the compiler then asks each engine for it). It's then in the command bar and in Settings → Keyboard, and has its shortcut if it has a `key`. Without one the user can still give it one. A button for it is one line in `components/topbar.ts`.
- **A panel:**
  1. Make its content in `web/src/components/`: a function that returns a `PartView`.
  2. Add its name, icon and usual side to `web/src/dock/panels.ts`, and the function to `web/src/components/panels.ts` (the compiler asks for it).

  It can then be dragged, floated, hidden, saved and put in place from the menus. For a shortcut of its own, add an action.
- **A ready-made layout:** one entry in `READY` in `web/src/dock/presets.ts`.
- **An event on the stream:**
  1. Add its name (`PageEventName`) and its type to `internal/api`, and run `make rules`.
  2. Publish it. Use `pageHub.publish` for one page, or add a `pubsub.Latest` source to `pageEvents` for every page.
  3. Listen for it in `openPageEvents` (`web/src/api/client.ts`) and handle it in `web/src/state/pageEvents.ts`.
- **A language:** see [development.md](development.md#adding-a-language).

## Tests

- Go tests sit next to their code.
  - `server_test.go` drives the real handler with fake services.
  - The runner and process tests run real programs. They skip languages whose compiler is missing, and test both memory-limit modes.
- The page has unit tests (Vitest, `*.test.ts`), without a browser: the rules of the dock, and `state/` against a made-up server (`web/src/testing/fakeServer.ts`).
- `web/e2e` drives the real `milli` in Chrome with Playwright (`make e2e`; the main parts only: `make e2e-quick`). Each Playwright worker has a Milli of its own (`servers.ts`, `setup.ts`), since only one page may hold the editor at a time.
- Run `make test` and `make lint` before sending a change.
