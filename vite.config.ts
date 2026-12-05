import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

/**
 * index.html carries the strict production CSP. The dev server needs inline scripts (React Fast Refresh
 * preamble) and a websocket back to Vite for HMR, so relax the policy only while serving.
 */
function devCsp(): Plugin {
  return {
    name: 'orb-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")
        .replace("connect-src 'self';", "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*;");
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devCsp()],
  base: './',
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
    },
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    target: 'chrome134',
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
});
