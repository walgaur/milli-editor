import { defineConfig } from 'vite';

// The Go server listens on 127.0.0.1:7070 and rejects requests whose Origin
// is not its own, so proxied requests get their Origin rewritten.
const apiTarget = 'http://127.0.0.1:7070';
const apiOrigin = 'http://localhost:7070';

export default defineConfig({
  base: '/',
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
