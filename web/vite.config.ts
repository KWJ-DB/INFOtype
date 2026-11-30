import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Each build has its own id, so the iPhone app's saved data from an older version is dropped.
  define: { 'import.meta.env.VITE_BUILD_ID': JSON.stringify(String(Date.now())) },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: false },
      '/calendar/feed': { target: 'http://localhost:3000', changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    // Lets the quick timetable page fetch the scan screen's files ahead of time (see scripts/scan-prefetch.mjs).
    manifest: true,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // the "c" marks names unlike any earlier build's (a file once answered wrongly is never asked for again)
        entryFileNames: 'assets/[name]-[hash]-c.js',
        chunkFileNames: 'assets/[name]-[hash]-c.js',
        assetFileNames: 'assets/[name]-[hash]-c[extname]',
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react';
          return undefined;
        },
      },
    },
  },
});
