# Milli user guide

Everything Milli does, in detail. For a quick start, see the [README](../README.md).

- [Files and folders](#files-and-folders)
- [Editing](#editing)
- [Running](#running)
- [Test cases](#test-cases)
- [Terminal](#terminal)
- [Appearance](#appearance)
- [Status bar](#status-bar)
- [Commands](#commands)
- [Remote access](#remote-access)
- [Top bar icon](#top-bar-icon)
- [Where files live](#where-files-live)
- [Limits](#limits)

## Files and folders

- **Real files on disk.** Open any folder, the way VS Code's "Open Folder" works (a git repository is just a folder).
- **Startup.** Milli reopens the last folder. With none (first launch, or it was moved or deleted), it asks where to save: **choose a folder** (or create one), or **continue without a folder**.
- **Temporary files** (no folder): files live in a private folder in the system's temp directory. They survive page reloads but are **deleted when Milli stops**; the explorer says so. **Save to a Folder…** moves them into a folder you pick (asking before replacing files there), and Milli keeps saving there.
- **Where a file is saved is always visible.** The explorer shows the folder's name and path (click the path to copy it), hovering a tab shows the file's full path, and the folder menu (click the folder name) has Open Folder, recent folders, Copy Path and Open in File Manager. Right-click a file for Copy Path / Open in File Manager.
- **Open in one place at a time.** One browser tab, in any browser or on any device. Anywhere else, Milli offers **Use here**, which brings over your open files, unsaved changes and STDIN text (programs running in the old tab stop).
- **Git changes.** In a git repository, files changed since the last commit are marked in the explorer: **M** modified, **U** new (not in git yet), **A** added, **R** renamed, **C** (red) for a conflict, and a dot on folders with changes inside. Right-click a changed file for **Show Changes**: the file next to what it was in the last commit, side by side (or **Inline**, and in one column on narrow windows). It includes unsaved edits and follows them as you type; click a line to edit it there, Esc goes back. The markers follow commits and checkouts made in a terminal too. That's all on purpose: for history, branches and the rest, use git in the terminal. Settings → General → **Git changes** turns it off.
- **Duplicate** (right-click a file or folder) makes `bfs_copy.cpp` (then `bfs_copy2.cpp`, …) or `graphs_copy/` next to the original. The copy opens with its name ready to edit (Escape keeps `_copy`). Test cases and language choices are copied too, and a file with unsaved edits is copied as shown in the editor. Nothing existing is ever overwritten.

## Editing

| Keys | Action |
|---|---|
| <kbd>Ctrl</kbd>+scroll, <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | Font size bigger / smaller / reset |
| <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | Move a line |
| <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | Copy a line |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>K</kbd> | Delete a line |
| <kbd>Ctrl</kbd>+<kbd>/</kbd> | Toggle a comment |
| <kbd>Ctrl</kbd>+click, <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> | Add a cursor |
| <kbd>Ctrl</kbd>+<kbd>D</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> | Add the next occurrence / select all occurrences |

Moving, copying and deleting lines also work in the I/O tab's boxes (STDIN, a test case's input and expected output), with the same shortcuts. Multiple cursors aren't available in the Lightweight engine (a native textarea has one cursor). Shortcuts can be changed in Settings → Keyboard and work the same in every engine (in a browser on a Mac, Ctrl is ⌘).

**Go to file** (<kbd>Ctrl</kbd>+<kbd>P</kbd>): type part of a name (`bfs`; letters in order also match, so `bfsit` finds `bfs_iterative.cpp`). Put a folder first to search only inside it: `hello/test` looks for `test` under `hello/`. With nothing typed, recently opened files come first. `.git`, `node_modules`, `__pycache__`, virtual environments and the like are skipped; huge folders list the first 20,000 files.

**Quick settings** (<kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>): a search box like VS Code's command palette. Type to find a setting (loose matching: "wwr" finds Word wrap). Enter toggles a switch, opens a choice (theme, colour theme, font, editor engine, tab size) or takes a number. Escape goes back a step, then closes. <kbd>Ctrl</kbd>+<kbd>,</kbd> opens the full Settings with its search box ready.

**Settings** has tabs (Appearance, Editor, Running, Languages, Terminal, Keyboard, General) and a search box that finds any setting, including shortcuts. **Reset this tab** resets only that tab; General → Reset All resets everything.

## Running

Run (<kbd>Ctrl</kbd>+<kbd>Enter</kbd>) saves the file if needed, then compiles and runs it.

- **Every file runs on its own.** Each open file has its own input, output and console. Several files can run at once (up to 7). A running file's tab shows a spinner. Closing a file's tab stops its program; closing or reloading the browser tab stops all of its programs.
- **I/O tab** (default): what you type in STDIN is the program's entire input. Empty STDIN means end-of-input right away (`input()` raises `EOFError`).
- **Console tab:** a simple terminal. Type under the output while the program runs and press Enter; **EOF** (or <kbd>Ctrl</kbd>+<kbd>D</kbd>) ends input.
- **Which compiler or interpreter runs:** Milli finds every one installed: on your PATH (`python3.14`, `g++-14`, `clang++`, …) and in the usual install folders (pyenv, uv, mise, nvm, fnm, Volta, SDKMAN, `/usr/lib/jvm`). It runs the newest (for C/C++, the newest GCC; Clang is listed too). The version shows next to the language in the top bar: pick another there and it stays picked until you change it; **Latest** goes back to the newest. If a picked version is removed, Milli says so and uses the latest. **↻** looks again after you install one. Milli doesn't install them: install them the usual way for your system.
- **Settings → Languages:** each language's versions, its flags, and **Your paths**: add a program Milli didn't find (a virtualenv's Python, a JDK in `/opt`), one path each. It's listed with the rest, and replaces a found one with the same version. **Skip folders** stops Milli listing what's in a folder (say `~/.local/share/uv`), including links into it; each shows how many versions it hides. Patterns work too: `*` matches part of a name and `**` any folders, and one without a leading `/` or `~/` matches anywhere (`uv` or `*/uv/*` skips every `uv` folder; `/usr/lib/jvm/java-1*` skips Java 11 to 19; `python3.9` skips that program). Your paths are always listed. Python 2 and Java before 11 aren't listed (Java also needs `javac` next to `java`: a runtime alone can't run `.java` files).
- **JavaScript** runs with Node.js. Read all of STDIN with `require('fs').readFileSync(0, 'utf8')`, or use `readline` in the console. `.js` files may use `import`; `.mjs` files are always modules.
- **Java** runs as a single file (`java File.java`, Java 11 or newer with the JDK): the file name doesn't have to match the class, nothing is left behind, and Java 25's short `void main() { … }` works. It compiles as it starts, so each run (and each test case) takes about half a second longer.
- **Output streams live,** with stderr in red. C/C++ output appears line by line; in the console, prompts without a newline (`printf("n: ")`) appear before the program waits. C++ that calls `sync_with_stdio(false)` keeps its fast buffer in I/O runs: print `std::endl` or `std::flush` to see output immediately.
- **Time and memory:** when a program ends, the output header shows how long it ran and its peak memory: the most it held at once, like a judge measures it (`ran 41 ms · memory 64 MB`). Python, Node and Java include their runtime (Python starts at about 10 MB). A program using only a few MB shows `≤ 3 MB`: that's as small as Milli can measure. A stopped program shows no memory.
- **Running programs** show in the status bar (`▶ solve.py 0:12`). Click for every program running on this Milli, with CPU, memory and a Stop button.
- **Timer** (the clock in the top bar): a stopwatch, or a countdown (type its length as hh:mm:ss; arrow keys step each part). Once started it shows the time; <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> starts and pauses it. When a countdown ends it says **Time's up** and keeps counting how far over, in red. It carries on across reloads and restarts.

## Test cases

Turn on **Test cases** (the switch at the top of the I/O tab, or Settings → Running) to give a file several inputs, like LeetCode. Each case has an input and an optional **expected output**.

- **Run** compiles once and runs every case in order; ▶ in the INPUT header runs only the shown case. A failing case doesn't stop the others.
- Case tabs show the result: passed (green), wrong answer or error (red), no expected output (green ring). Each case shows its time and peak memory; the summary reads e.g. `2/3 passed · max 41 ms, 12 MB`.
- **Checked like a judge:** line by line, ignoring `\r`, trailing spaces and empty lines at the end. A wrong answer says where (`Line 3 differs: expected "5", got "4".`) and marks the differing lines. Editing the expected output re-checks without running again.
- Cases belong to the file, not your project. They survive restarts, follow renames and moves, and are deleted with the file.
- Up to 50 cases per file, 500 KB each. Right-click a case tab (or ⋯) to run, duplicate or delete it.

## Terminal

<kbd>Ctrl</kbd>+<kbd>`</kbd> opens a terminal in the open folder: your own shell (`$SHELL`), with colours, `vim`, `htop` and the rest.

- **Drop-down or bottom panel** (Settings → Terminal → Mode, or the button in its header). The drop-down slides down over the editor and <kbd>Ctrl</kbd>+<kbd>`</kbd> hides it again (when it has focus; otherwise it focuses it). The bottom panel sits below the editor. Drag the edge to resize; ⤢ fills the window.
- **Tabs and splits:** <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>`</kbd> opens a new tab, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>5</kbd> splits the terminal you're in (the buttons split right or down), up to 4 in a tab. A split starts in the same folder. A tab is named after what runs in it (`bash`, `vim`, `python3`).
- **It keeps running.** Hiding it, reloading the page or **Use here** in another tab don't stop anything: the same shells come back with what they showed. A shell that exits closes its pane. If Milli restarts, the tabs and splits come back with new shells in the same folders.
- **Connected to the editor.** The folder the terminal is in is marked in the explorer, right-click a folder (or file) for **Open in Terminal**, and clicking a file path in the output (`main.cpp:12:5`, from a compiler or `grep -n`) opens it at that line.
- **Keys go to the shell:** <kbd>Ctrl</kbd>+<kbd>C</kbd>, <kbd>Ctrl</kbd>+<kbd>R</kbd>, <kbd>Ctrl</kbd>+<kbd>P</kbd> and the rest do what they do in any terminal. Copy and paste are <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> / <kbd>V</kbd>, find is <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd> change the terminal's font size. Milli's terminal shortcuts, Run, Settings and Quick settings still work.
- **Settings → Terminal:** mode, colour theme (**Match editor**, or One Dark, Dracula, Tokyo Night, Nord, Gruvbox, Solarized, GitHub Light), font and size (the editor's by default), cursor, copy on select, scrollback and the shell to run.
- **Fast with lots of output:** it draws with the graphics card, and a program that prints faster than the page can show is paused for a moment instead of freezing the page.
- **Remote access:** while Milli can be reached from other machines (and always in public mode), the terminal is off until **Allow over remote access** is on: anyone who gets in gets a shell. It can also be turned off altogether.

## Appearance

- **Editor engine** (Settings → Editor): **Monaco** (VS Code's editor, the default), **CodeMirror 6**, **Ace**, or **Lightweight** ([prism-code-editor](https://github.com/FIameCaster/prism-code-editor): the fastest feel for short snippets; it slows down past about 1,000 lines). Only the chosen engine is downloaded. Switching keeps open files and unsaved edits.
- **Colour themes are per engine,** and each engine remembers its own. **Default** follows Light/Dark.
  - Monaco colours code exactly like VS Code, using VS Code's own grammars and built-in themes (see [NOTICE](../web/src/engines/vscode/NOTICE.md)).
  - Ace: its 48 bundled themes. CodeMirror: One Dark plus the [@uiw theme pack](https://github.com/uiwjs/react-codemirror/tree/master/themes). Lightweight: 14 themes.
- **Font** (Settings → Appearance): any font installed on your computer, monospaced ones first. Used for the editor, input and output.
- **Live preview:** arrowing through themes, Light/Dark or fonts shows each one right away. Enter keeps it; Escape puts the saved one back.
- **Minimap** and **Smooth caret** are in Settings → Editor.

## Status bar

Left: save state, cursor position (click to go to a line) and tab size. Right: editor engine, colour theme, light/dark and font size.

**System usage** (on by default): the machine's CPU (with a one-minute sparkline) and memory, plus **DISK**, the size of the open folder. Click for details; turn it off in Settings → General.

## Commands

`milli` prints a link with an access token. Opening it sets a cookie and takes you to `http://localhost:7070/`, which you can bookmark. (In [public mode](#remote-access) the link has no token: opening it asks for the password.)

| Command | What it does |
|---|---|
| `milli` or `milli serve [--port N]` | Start and print the link |
| `milli serve --host 0.0.0.0` | Accept connections from other machines ([remote access](#remote-access)) |
| `milli serve --public-url https://…` | The address users open when behind a domain or reverse proxy |
| `milli serve --mode public` | Ask for a password ([remote access](#remote-access)); `milli config set mode public` sets it up and keeps it |
| `milli url` | Print the link again |
| `milli config` | Show the settings (port, host, public URL, mode) |
| `milli config set <setting> <value>` / `unset <setting>` | Change a setting, or put it back to its default |
| `milli token regenerate` | New token; old links stop working |
| `milli password set`, `milli totp setup` / `off`, `milli signout` | Public mode's sign-in ([remote access](#remote-access)) |
| `milli lang list` | Every compiler/interpreter found for each language; `*` marks the one Run uses |
| `milli service install` / `uninstall` | Set up / remove the background service (systemd, starts at login) |
| `milli service start` / `stop` / `restart` / `status` | Control the background service |
| `milli tray [--autostart on\|off]` | Show Milli in the desktop's top bar ([top bar icon](#top-bar-icon)) |
| `milli version` | Print the version |
| `milli about` | Who made Milli, its license, and how this copy was built (GitHub release, Fedora COPR or from source) |

**Upgrades.** After an upgrade (`dnf upgrade`, a new `.rpm` or `.deb`, a new download), a running Milli restarts as the new version by itself, once no program of yours is running; the top bar icon does too. Terminals come back with a new shell in the same folder, temporary files are kept, and the editor offers to reload the page.

**One Milli per user.** Starting a second one prints the running one's link and stops. Milli never changes port by itself: if another program has the port, it says so and suggests a free one. Use `milli serve --port N` once, or `milli config set port N` for good.

The service is a normal systemd user unit, so `systemctl --user status milli` and `journalctl --user -u milli -f` (logs) work too.

## Remote access

By default Milli only accepts connections from the machine it runs on. To use it from other computers, pick one of its two **modes**:

| Mode | Who gets in | For |
|---|---|---|
| **private** (the default) | anyone with the link `milli url` prints (it carries the access token) | your own computer, or a machine on your home network (a Raspberry Pi, say) |
| **public** | only someone with the **password**, and the **code from your phone** if you set up TOTP | a server on the internet (an AWS EC2 instance, a VPS), best behind a domain and HTTPS |

Private mode is today's link and nothing more: whoever has the link has your files and can run code as you. **Anything reachable from the internet should be in public mode.**

### Private mode on your home network

```sh
milli config set host 0.0.0.0    # listen on the network, not just this machine
milli url                        # the link, with this machine's address
```

Open the link once on each computer or phone at home; the browser remembers it (bookmark `http://<address>:7070/` after that). Over plain HTTP the link and your code travel unencrypted on your network. `milli token regenerate` makes a new link; old ones stop working.

When Milli in private mode can be reached from other machines, it says so when it starts and points to public mode. Putting a domain or a reverse proxy in front of private mode opens it to whoever finds the link: that's up to you, and it's what public mode is for.

### Public mode on a server

**1. Switch to public mode.** In a terminal on the server (over SSH):

```sh
milli config set mode public
```

It walks you through it:

- **A password**: at least 12 characters, with an uppercase and a lowercase letter, a number and a symbol. It isn't shown as you type and is stored only as a slow, salted hash.
- **Two-factor sign-in (TOTP), recommended:** a QR code appears in the terminal; scan it with an authenticator app (Aegis, 2FAS, Google Authenticator, Bitwarden, 1Password…), or type the key shown under it. Signing in then also needs the 6-digit code your app shows. You can skip it and turn it on later.

Nothing switches until both steps are done (Ctrl+C leaves Milli in private mode). When Milli next starts in public mode it makes a new access token, so links from private mode stop working.

**2. Put Milli behind a reverse proxy with HTTPS (recommended).** Without HTTPS, your password, code and files cross the network unencrypted; Milli still works, and the choice is yours. Milli doesn't deal with certificates: it stays on `127.0.0.1` and the proxy, which holds the certificate, passes requests to it. [Caddy](https://caddyserver.com) is the simplest: it gets the certificate by itself. Point the domain at the server, then:

```
# /etc/caddy/Caddyfile
milli.example.com {
    reverse_proxy localhost:7070 {
        flush_interval -1
    }
}
```

With nginx (and a certificate from certbot), the important lines are:

```nginx
location / {
    proxy_pass http://127.0.0.1:7070;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;   # tells Milli the browser used HTTPS
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;   # shown when someone signs in elsewhere
    proxy_set_header Upgrade $http_upgrade;       # the terminal
    proxy_set_header Connection "upgrade";
    proxy_buffering off;        # live output
    proxy_read_timeout 1h;      # long-running programs
}
```

`X-Forwarded-Proto` tells Milli the browser used HTTPS, which turns on the HTTPS-only protections below. Keep port 7070 closed in the server's firewall (on AWS, the security group): only the proxy needs it. `milli config set public-url https://milli.example.com` is optional; it's only the address Milli prints.

**3. Start it as a service** (it runs `milli serve` without flags, so it uses what `milli config` saved):

```sh
milli service install
milli service start
loginctl enable-linger $USER    # once: keep it running when you're not logged in
```

The service won't start in public mode until a password is set; it says to run `milli config set mode public`. After changing a setting, run `milli service restart`.

### Signing in

Open your domain: Milli asks for the password (and the code from your app). A wrong one is refused without saying which part was wrong.

- **One browser at a time.** Signing in somewhere new signs out the browser that was signed in; that page says where the new sign-in came from and when. If it wasn't you, change the password (below).
- **Log out** is the icon at the right end of the top bar (and in Ctrl+K). With unsaved changes it asks first.
- **Signed out by itself** after **30 minutes without typing, clicking or scrolling** (Settings → General → **Sign out after**, 5 to 1440 minutes), and about a minute after the last tab is closed. Restarting Milli, or an upgrade, keeps you signed in.
- **Signed out while working?** The sign-in screen appears over the page, saying why. Sign in again and the page comes back with your unsaved changes.
- **The terminal stays off** until you turn on Settings → Terminal → **Allow over remote access**: a terminal is a shell on your server.

Everything about signing in is changed in a terminal on the server, never from the browser. None of these asks for the old password or code: running them on the server, as your user, is the proof. Each one signs out whoever is signed in.

| Command | What it does |
|---|---|
| `milli password set` | Set a new password (forgot it? this is how) |
| `milli totp setup` | Turn TOTP on, or set it up again on a new phone (the old codes work until the new one is confirmed) |
| `milli totp off` | Turn TOTP off: signing in needs only the password |
| `milli signout` | Sign out whoever is signed in, at once |
| `milli config set mode private` | Back to private mode (the password and TOTP are kept for next time) |

### How it stays safe

- **Public mode:** every request needs the signed-in session, except the sign-in page itself and the page's own files. The session's cookie can't be read by scripts, is sent only to Milli's own address, and ends with the browser. Milli keeps only a hash of it. Each TOTP code works once, so one seen over your shoulder is useless. Over HTTPS, the cookie is also sent only over HTTPS, browsers are told to use only HTTPS for your domain from then on, and a page at your address over plain HTTP can't change anything.
- **Private mode:** every request needs the token. Its cookie is `HttpOnly` and `SameSite=Strict` (and `Secure` over HTTPS).
- **Both:** requests must come from Milli's own page, so other sites can't make your browser use it. The page runs only Milli's own code (a strict Content-Security-Policy), so a file name or program output that looks like HTML can't run as code in it.
- **What's yours to look after:** the server around Milli. If someone has your password and code, they have what your user has on that machine, so don't keep credentials there that reach further (on AWS: no IAM role on the instance, no `~/.aws` keys).

## Top bar icon

Show Milli in your desktop's top bar (GNOME, KDE, XFCE, Cinnamon…): whether it's running, and one click to open the editor. It's off until you turn it on:

```sh
milli tray --autostart on    # show it now and at every login
milli tray --autostart off   # stop showing it at login
milli tray                   # show it just for now (Ctrl+C removes it)
```

The menu shows whether Milli runs (a green dot) and **the programs it's running**, one line each with a stop icon: click **Stop solve.py · since 14:02** to stop it (and **Stop all programs** when there are several). Then **Open editor** (starts Milli first if it's stopped), **Copy link**, **Start / Stop Milli** (the background service if it's set up), **Show in top bar at login**, and **Quit tray icon**, which removes only the icon: Milli keeps running.

The icon is a separate small process; Milli itself doesn't need it, and on a server nothing changes. **On GNOME** (e.g. Fedora), tray icons need the AppIndicator extension. `milli tray` tells you if it's missing and how to install it:

```sh
sudo dnf install gnome-shell-extension-appindicator
gnome-extensions enable appindicatorsupport@rgcjonas.gmail.com   # then log out and in
```

## Where files live

| What | Where | Moved by |
|---|---|---|
| Settings, token, state | `~/.config/milli/` | `XDG_CONFIG_HOME` |
| Test cases | `~/.local/share/milli/cases/` | `XDG_DATA_HOME` |
| Runs and temporary files | `/tmp/milli-runs-<your user id>/`, `/tmp/milli-temp-*/` | `TMPDIR` |
| Log of a Milli started from the top bar icon | `~/.local/state/milli/serve.log` | `XDG_STATE_HOME` |

To move runs and temporary files (useful if `/tmp` is small; on Fedora it lives in RAM):

```sh
mkdir -p ~/milli-tmp && TMPDIR=~/milli-tmp milli
```

For the background service, add `Environment=TMPDIR=/home/you/milli-tmp` under `[Service]` in `~/.config/systemd/user/milli.service`, then run `systemctl --user daemon-reload` and `milli service restart`. Running `milli service install` again rewrites that file.

In `~/.config/milli/`:

| File | Contents |
|---|---|
| `config.toml` | Port, host, public URL and mode (change them with `milli config`) |
| `token` | Access token (mode `0600`) |
| `login.toml` | Public mode: the password's hash and the TOTP key (change them with `milli password set`, `milli totp setup`; mode `0600`) |
| `session.toml` | Public mode: the signed-in browser (Milli keeps only a hash of its cookie) |
| `milli.lock` | Held while Milli runs; records its PID and port |
| `settings.toml` | Every setting: editor, languages (flags, your paths, skip folders), limits, terminal, shortcuts |
| `state.toml` | Last folder, recent folders, language overrides, panel sizes, the timer, the terminal's tabs and splits |

The `.toml` files are plain text, easy to read and edit. Change settings in Settings or in `settings.toml` (reload the page to see the change; a mistake is reported with its line). Copy `settings.toml` to another computer to set Milli up the same way there. Milli rewrites these files when something changes, so keep your own notes elsewhere: comments you add are dropped. Files from older versions (`settings.json`, …) are converted the first time Milli starts.

## Limits

Set in Settings → Running.

- **No timeout.** A program runs until it ends or you press **Stop**, which kills the whole process tree, even during compilation.
- **Memory limit** (default 1024 MB) applies to the program (with every process it starts), not the compiler; a compiler is stopped at 2 GB.
- **Output limit** (default 2 MB, stdout and stderr together). Hitting it stops the program and keeps the output so far.
- stdout and stderr are separate streams, so two lines written within about a millisecond of each other may show in either order.
