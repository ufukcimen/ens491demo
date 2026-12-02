import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    // The UI imports the shared message catalogue and types from ../engine.
    fs: { allow: [path.resolve(here, '..')] },
    proxy: { '/api': `http://127.0.0.1:${process.env.AIDP_PORT ?? 4317}` },
  },
  build: { outDir: path.join(here, 'dist'), emptyOutDir: true, chunkSizeWarningLimit: 900 },
});
