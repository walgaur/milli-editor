// Must be imported before prismjs: stops Prism from auto-highlighting the page on load.
(globalThis as unknown as { Prism?: { manual?: boolean } }).Prism = { manual: true };

export {};
