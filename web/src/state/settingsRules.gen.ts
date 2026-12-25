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
    "ace"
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
  "timeLimitSec": {
    "min": 0,
    "max": 3600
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
    "timeLimitSec": 5,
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

/** A setting: its path in the document, and what it accepts. */
export interface Field {
  path: string;
  kind: 'number' | 'choice' | 'text' | 'toggle' | 'special';
  /** A number's range. */
  min?: number;
  max?: number;
  /** A choice's values. */
  values?: readonly (string | number)[];
  /** A text's pattern (a regular expression source; use the 'u' flag), and whether it's kept in lower case. */
  pattern?: string;
  lower?: boolean;
}

/** Where each setting is in the document; and those that are numbers, and on/off switches. */
export type SettingPath = 'editor.fontSize' | 'editor.theme' | 'editor.colorThemes' | 'editor.wordWrap' | 'editor.tabSize' | 'editor.engine' | 'editor.smoothCaret' | 'editor.minimap' | 'editor.fontFamily' | 'editor.showSystemUsage' | 'editor.gitChanges' | 'editor.accent' | 'editor.statusBarHidden' | 'editor.uiFont' | 'editor.uiFontSize' | 'editor.autoSave' | 'editor.autoSaveDelay' | 'languages' | 'limits.memoryLimitMB' | 'limits.timeLimitSec' | 'limits.outputLimitMB' | 'terminal.enabled' | 'terminal.allowRemote' | 'terminal.mode' | 'terminal.shell' | 'terminal.fontFamily' | 'terminal.fontSize' | 'terminal.colorTheme' | 'terminal.cursorStyle' | 'terminal.cursorBlink' | 'terminal.copyOnSelect' | 'terminal.scrollback' | 'access.signOutAfter' | 'keybindings';
export type NumberPath = 'editor.fontSize' | 'editor.uiFontSize' | 'editor.autoSaveDelay' | 'limits.memoryLimitMB' | 'limits.timeLimitSec' | 'limits.outputLimitMB' | 'terminal.fontSize' | 'terminal.scrollback' | 'access.signOutAfter';
export type TogglePath = 'editor.wordWrap' | 'editor.smoothCaret' | 'editor.minimap' | 'editor.showSystemUsage' | 'editor.gitChanges' | 'terminal.enabled' | 'terminal.allowRemote' | 'terminal.cursorBlink' | 'terminal.copyOnSelect';

/** Every setting, in the order of the server's rules (a Go test checks none is missing). */
export const FIELDS: readonly Field[] = [
  {
    "path": "editor.fontSize",
    "kind": "number",
    "min": 8,
    "max": 32
  },
  {
    "path": "editor.theme",
    "kind": "choice",
    "values": [
      "light",
      "dark"
    ]
  },
  {
    "path": "editor.colorThemes",
    "kind": "special"
  },
  {
    "path": "editor.wordWrap",
    "kind": "toggle"
  },
  {
    "path": "editor.tabSize",
    "kind": "choice",
    "values": [
      2,
      4,
      8
    ]
  },
  {
    "path": "editor.engine",
    "kind": "choice",
    "values": [
      "monaco",
      "codemirror",
      "ace"
    ]
  },
  {
    "path": "editor.smoothCaret",
    "kind": "toggle"
  },
  {
    "path": "editor.minimap",
    "kind": "toggle"
  },
  {
    "path": "editor.fontFamily",
    "kind": "text",
    "pattern": "^[\\p{L}\\p{N} ._\\-+&'()!,]{0,100}$"
  },
  {
    "path": "editor.showSystemUsage",
    "kind": "toggle"
  },
  {
    "path": "editor.gitChanges",
    "kind": "toggle"
  },
  {
    "path": "editor.accent",
    "kind": "text",
    "pattern": "^#[0-9a-fA-F]{6}$",
    "lower": true
  },
  {
    "path": "editor.statusBarHidden",
    "kind": "special"
  },
  {
    "path": "editor.uiFont",
    "kind": "text",
    "pattern": "^[\\p{L}\\p{N} ._\\-+&'()!,]{0,100}$"
  },
  {
    "path": "editor.uiFontSize",
    "kind": "number",
    "min": 9,
    "max": 28
  },
  {
    "path": "editor.autoSave",
    "kind": "choice",
    "values": [
      "off",
      "delay",
      "focus"
    ]
  },
  {
    "path": "editor.autoSaveDelay",
    "kind": "number",
    "min": 100,
    "max": 10000
  },
  {
    "path": "languages",
    "kind": "special"
  },
  {
    "path": "limits.memoryLimitMB",
    "kind": "number",
    "min": 16,
    "max": 1048576
  },
  {
    "path": "limits.timeLimitSec",
    "kind": "number",
    "min": 0,
    "max": 3600
  },
  {
    "path": "limits.outputLimitMB",
    "kind": "number",
    "min": 1,
    "max": 1024
  },
  {
    "path": "terminal.enabled",
    "kind": "toggle"
  },
  {
    "path": "terminal.allowRemote",
    "kind": "toggle"
  },
  {
    "path": "terminal.mode",
    "kind": "choice",
    "values": [
      "dropdown",
      "panel"
    ]
  },
  {
    "path": "terminal.shell",
    "kind": "special"
  },
  {
    "path": "terminal.fontFamily",
    "kind": "text",
    "pattern": "^[\\p{L}\\p{N} ._\\-+&'()!,]{0,100}$"
  },
  {
    "path": "terminal.fontSize",
    "kind": "number",
    "min": 8,
    "max": 32
  },
  {
    "path": "terminal.colorTheme",
    "kind": "choice",
    "values": [
      "editor",
      "one-dark",
      "dracula",
      "solarized-dark",
      "solarized-light",
      "gruvbox-dark",
      "nord",
      "tokyo-night",
      "github-light"
    ]
  },
  {
    "path": "terminal.cursorStyle",
    "kind": "choice",
    "values": [
      "block",
      "bar",
      "underline"
    ]
  },
  {
    "path": "terminal.cursorBlink",
    "kind": "toggle"
  },
  {
    "path": "terminal.copyOnSelect",
    "kind": "toggle"
  },
  {
    "path": "terminal.scrollback",
    "kind": "number",
    "min": 500,
    "max": 100000
  },
  {
    "path": "access.signOutAfter",
    "kind": "number",
    "min": 5,
    "max": 1440
  },
  {
    "path": "keybindings",
    "kind": "special"
  }
];

/** Settings documents with what the server makes of them (Normalize), for testing the page's normalizing. */
export const NORMALIZE_EXAMPLES: { input: unknown; output: Settings }[] = [
  {
    "input": {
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
        "timeLimitSec": 5,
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
      "keybindings": {
        "bad id": "K",
        "run": "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        "save": "Mod+S"
      }
    },
    "output": {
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
        "timeLimitSec": 5,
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
      "keybindings": {
        "save": "Mod+S"
      }
    }
  },
  {
    "input": {
      "editor": {
        "fontSize": -3,
        "theme": "x",
        "colorThemes": null,
        "wordWrap": false,
        "tabSize": 5,
        "engine": "",
        "smoothCaret": false,
        "minimap": false,
        "fontFamily": "{",
        "showSystemUsage": false,
        "gitChanges": false,
        "accent": "red",
        "statusBarHidden": null,
        "uiFont": "\"",
        "uiFontSize": 0,
        "autoSave": "",
        "autoSaveDelay": 0
      },
      "languages": {},
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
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
    },
    "output": {
      "editor": {
        "fontSize": 8,
        "theme": "dark",
        "colorThemes": {},
        "wordWrap": false,
        "tabSize": 4,
        "engine": "monaco",
        "smoothCaret": false,
        "minimap": false,
        "fontFamily": "",
        "showSystemUsage": false,
        "gitChanges": false,
        "accent": "#7c8cff",
        "statusBarHidden": [],
        "uiFont": "",
        "uiFontSize": 9,
        "autoSave": "delay",
        "autoSaveDelay": 100
      },
      "languages": {},
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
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
    }
  },
  {
    "input": {
      "editor": {
        "fontSize": 14,
        "theme": "dark",
        "colorThemes": {
          "monaco": "Bad!",
          "vim": "x"
        },
        "wordWrap": false,
        "tabSize": 4,
        "engine": "monaco",
        "smoothCaret": false,
        "minimap": false,
        "fontFamily": "",
        "showSystemUsage": true,
        "gitChanges": true,
        "accent": "#7c8cff",
        "statusBarHidden": [
          "A",
          "a",
          "a",
          "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        ],
        "uiFont": "",
        "uiFontSize": 13,
        "autoSave": "delay",
        "autoSaveDelay": 1000
      },
      "languages": {},
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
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
    },
    "output": {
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
        "statusBarHidden": [
          "a"
        ],
        "uiFont": "",
        "uiFontSize": 13,
        "autoSave": "delay",
        "autoSaveDelay": 1000
      },
      "languages": {},
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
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
    }
  },
  {
    "input": {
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
        "memoryLimitMB": 1073741824,
        "timeLimitSec": 0,
        "outputLimitMB": -1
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
    },
    "output": {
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
        "memoryLimitMB": 1048576,
        "timeLimitSec": 0,
        "outputLimitMB": 1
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
    }
  },
  {
    "input": {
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
        "timeLimitSec": 5,
        "outputLimitMB": 2
      },
      "terminal": {
        "enabled": false,
        "allowRemote": false,
        "mode": "x",
        "shell": "a\nb",
        "fontFamily": ";",
        "fontSize": 1000,
        "colorTheme": "x",
        "cursorStyle": "x",
        "cursorBlink": false,
        "copyOnSelect": false,
        "scrollback": 1
      },
      "access": {
        "signOutAfter": 30
      },
      "keybindings": {}
    },
    "output": {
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
        "timeLimitSec": 5,
        "outputLimitMB": 2
      },
      "terminal": {
        "enabled": false,
        "allowRemote": false,
        "mode": "panel",
        "shell": "",
        "fontFamily": "",
        "fontSize": 32,
        "colorTheme": "editor",
        "cursorStyle": "block",
        "cursorBlink": false,
        "copyOnSelect": false,
        "scrollback": 500
      },
      "access": {
        "signOutAfter": 30
      },
      "keybindings": {}
    }
  },
  {
    "input": {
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
      "languages": {
        "c": {
          "flags": "",
          "paths": [
            "/opt/x",
            "/opt/xy",
            "/opt/xyy",
            "/opt/xyyy",
            "/opt/xyyyy",
            "/opt/xyyyyy",
            "/opt/xyyyyyy",
            "/opt/xyyyyyyy",
            "/opt/xyyyyyyyy",
            "/opt/xyyyyyyyyy",
            "/opt/xyyyyyyyyyy",
            "/opt/xyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyyyyy"
          ]
        },
        "python": {
          "flags": "",
          "paths": [
            "/a"
          ],
          "skip": [
            "~/uv"
          ]
        }
      },
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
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
    },
    "output": {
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
      "languages": {
        "c": {
          "flags": "",
          "paths": [
            "/opt/x",
            "/opt/xy",
            "/opt/xyy",
            "/opt/xyyy",
            "/opt/xyyyy",
            "/opt/xyyyyy",
            "/opt/xyyyyyy",
            "/opt/xyyyyyyy",
            "/opt/xyyyyyyyy",
            "/opt/xyyyyyyyyy",
            "/opt/xyyyyyyyyyy",
            "/opt/xyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyyyy",
            "/opt/xyyyyyyyyyyyyyyy"
          ]
        },
        "python": {
          "flags": "",
          "paths": [
            "/a"
          ],
          "skip": [
            "~/uv"
          ]
        }
      },
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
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
    }
  },
  {
    "input": {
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
        "accent": "#ABCDEF",
        "statusBarHidden": [],
        "uiFont": "",
        "uiFontSize": 100,
        "autoSave": "sometimes",
        "autoSaveDelay": 5
      },
      "languages": {},
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
        "outputLimitMB": 2
      },
      "terminal": {
        "enabled": false,
        "allowRemote": false,
        "mode": "panel",
        "shell": "  /bin/zsh -l  ",
        "fontFamily": "",
        "fontSize": 14,
        "colorTheme": "nord",
        "cursorStyle": "block",
        "cursorBlink": true,
        "copyOnSelect": false,
        "scrollback": 5000
      },
      "access": {
        "signOutAfter": 99999
      },
      "keybindings": {}
    },
    "output": {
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
        "accent": "#abcdef",
        "statusBarHidden": [],
        "uiFont": "",
        "uiFontSize": 28,
        "autoSave": "delay",
        "autoSaveDelay": 100
      },
      "languages": {},
      "limits": {
        "memoryLimitMB": 1024,
        "timeLimitSec": 5,
        "outputLimitMB": 2
      },
      "terminal": {
        "enabled": false,
        "allowRemote": false,
        "mode": "panel",
        "shell": "/bin/zsh -l",
        "fontFamily": "",
        "fontSize": 14,
        "colorTheme": "nord",
        "cursorStyle": "block",
        "cursorBlink": true,
        "copyOnSelect": false,
        "scrollback": 5000
      },
      "access": {
        "signOutAfter": 1440
      },
      "keybindings": {}
    }
  },
  {
    "input": {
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
        "timeLimitSec": 5,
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
    },
    "output": {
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
        "timeLimitSec": 5,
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
    }
  }
];
