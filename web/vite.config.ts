import { cpSync } from 'node:fs';
import { basename, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Excalidraw's fonts, served by Milli itself at /excalidraw/fonts (board/view.ts points it
 * there): the page may have no internet, and its content security policy allows only
 * Milli's own fonts. Xiaolai (Chinese and Japanese, 13 MB) is left out; the browser draws
 * those characters with a font of its own. A font Milli doesn't have isn't looked for on
 * esm.sh either (Excalidraw's fallback): the fallback is Milli too.
 */
function excalidrawFonts(): Plugin {
  let outDir = 'dist';
  let build = false;
  const fallback = '`https://esm.sh/';
  return {
    name: 'milli-excalidraw-fonts',
    configResolved: (config) => {
      outDir = config.build.outDir;
      build = config.command === 'build';
    },
    transform: (code, id) => {
      if (!id.includes('/@excalidraw/excalidraw/dist/') || !code.includes('ASSETS_FALLBACK_URL')) return null;
      if (!code.includes(fallback)) throw new Error(`${id}: Excalidraw's font fallback has changed; see vite.config.ts`);
      // biome-ignore lint/suspicious/noTemplateCurlyInString: it goes into Excalidraw's template string
      return { code: code.replaceAll(fallback, '`${location.origin}/excalidraw/esm/'), map: null };
    },
    closeBundle: () => {
      if (!build) return;
      cpSync('node_modules/@excalidraw/excalidraw/dist/prod/fonts', join(outDir, 'excalidraw', 'fonts'), {
        recursive: true,
        filter: (src) => basename(src) !== 'Xiaolai',
      });
    },
  };
}

// The Go server listens on 127.0.0.1:7070 and rejects requests whose Origin
// is not its own, so proxied requests get their Origin rewritten.
const apiTarget = 'http://127.0.0.1:7070';
const apiOrigin = 'http://localhost:7070';

export default defineConfig({
  base: '/',
  plugins: [excalidrawFonts()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 4096,
    // The licences of the npm packages bundled, with their texts; scripts/third-party-licenses.sh
    // adds the rest (Monaco's own third parties, the VS Code grammars, Go and its modules).
    license: { fileName: 'THIRD_PARTY_LICENSES.md' },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        ws: true, // terminals connect over WebSockets
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            if (proxyReq.getHeader('origin')) {
              proxyReq.setHeader('origin', apiOrigin);
            }
          });
          proxy.on('proxyReqWs', (proxyReq) => {
            if (proxyReq.getHeader('origin')) {
              proxyReq.setHeader('origin', apiOrigin);
            }
          });
        },
      },
    },
  },
});
