// Generated from the server's settings rules (internal/settings/rules.go) by `make rules`.
// Don't edit it: change rules.go and run `make rules` again (a Go test fails while this
// file is out of date).
import type { Settings } from '../api/types';

/** What each setting accepts. Patterns are regular expression sources (use the 'u' flag). */
export const RULES = {
  "fontSize": {
    "min": 8,
    "max": 32
  },
  "uiFontSize": {
    "min": 9,
    "max": 28
  },
  "tabSizes": [
    2,
    4,
    8
  ],
  "themes": [
    "light",
    "dark"
  ],
  "engines": [
    "monaco",
    "codemirror",
    "ace",
    "prism"
  ],
  "autoSaves": [
    "off",
    "delay",
    "focus"
  ],
  "autoSaveDelay": {
    "min": 100,
    "max": 10000
  },
  "colorThemeId": "^[a-z0-9][a-z0-9_-]{0,63}$",
  "fontFamily": "^[\\p{L}\\p{N} ._\\-+&'()!,]{0,100}$",
  "accent": "^#[0-9a-fA-F]{6}$",
  "statusItemId": "^[a-z][a-z-]{0,31}$",
  "maxStatusHidden": 32,
  "memoryLimitMB": {
    "min": 16,
    "max": 1048576
  },
  "outputLimitMB": {
    "min": 1,
    "max": 1024
  },
  "signOutAfter": {
    "min": 5,
    "max": 1440
  },
  "terminalModes": [
    "dropdown",
    "panel"
  ],
  "terminalCursors": [
    "block",
    "bar",
    "underline"
  ],
  "terminalThemes": [
    "editor",
    "one-dark",
    "dracula",
    "solarized-dark",
    "solarized-light",
    "gruvbox-dark",
    "nord",
    "tokyo-night",
    "github-light"
  ],
  "scrollback": {
    "min": 500,
    "max": 100000
  },
  "maxShellLength": 4096,
  "maxToolPaths": 16,
  "maxPathLength": 4096,
  "maxKeybindings": 200,
  "keybindingId": "^[A-Za-z][A-Za-z0-9]{0,63}$",
  "maxKeyComboLength": 64
};

/** The default settings. Each language's default flags come from the server. */
export const DEFAULT_SETTINGS: Settings = {
  "editor": {
    "fontSize": 14,
    "theme": "dark",
    "colorThemes": {},
    "wordWrap": false,
    "tabSize": 4,
    "engine": "monaco",
    "smoothCaret": false,
    "minimap": false,
    "fontFamily": "",
    "showSystemUsage": true,
    "gitChanges": true,
    "accent": "#7c8cff",
    "statusBarHidden": [],
    "uiFont": "",
    "uiFontSize": 13,
    "autoSave": "delay",
    "autoSaveDelay": 1000
  },
  "languages": {},
  "limits": {
    "memoryLimitMB": 1024,
    "outputLimitMB": 2
  },
  "terminal": {
    "enabled": true,
    "allowRemote": false,
    "mode": "panel",
    "shell": "",
    "fontFamily": "",
    "fontSize": 14,
    "colorTheme": "editor",
    "cursorStyle": "block",
    "cursorBlink": true,
    "copyOnSelect": false,
    "scrollback": 5000
  },
  "access": {
    "signOutAfter": 30
  },
  "keybindings": {}
};

/** Inputs with the server's verdicts, for testing the page's copies of the path checks. */
export const PATH_CHECKS = {
  "folder": [
    {
      "input": "",
      "ok": false
    },
    {
      "input": "/opt/python",
      "ok": true
    },
    {
      "input": "~/.local/share/uv",
      "ok": true
    },
    {
      "input": "*/uv/*",
      "ok": true
    },
    {
      "input": "uv",
      "ok": true
    },
    {
      "input": "**/x",
      "ok": true
    },
    {
      "input": "*",
      "ok": false
    },
    {
      "input": "/",
      "ok": false
    },
    {
      "input": "~",
      "ok": false
    },
    {
      "input": "~/",
      "ok": false
    },
    {
      "input": "/**",
      "ok": false
    },
    {
      "input": "[x",
      "ok": false
    },
    {
      "input": "a/[x/b",
      "ok": false
    },
    {
      "input": "a/[ab]/c",
      "ok": true
    },
    {
      "input": "a\\",
      "ok": false
    },
    {
      "input": "relative/dir",
      "ok": true
    }
  ],
  "toolPath": [
    {
      "input": "",
      "ok": true
    },
    {
      "input": "python3.12",
      "ok": true
    },
    {
      "input": "/opt/jdk-25/bin/java",
      "ok": true
    },
    {
      "input": "~/venvs/ml/bin/python",
      "ok": true
    },
    {
      "input": "./python",
      "ok": false
    },
    {
      "input": "bin/python",
      "ok": false
    },
    {
      "input": " /usr/bin/python3",
      "ok": false
    },
    {
      "input": "/usr/bin/py\nthon",
      "ok": false
    },
    {
      "input": "py thon",
      "ok": true
    }
  ]
};
