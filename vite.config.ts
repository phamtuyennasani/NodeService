import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('./web', import.meta.url)),
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  server: {
    // CRM requests and browser proofs are bound to APP_ORIGIN. Keep this origin
    // fixed and start the API with `npm run dev:web:api`, which sets
    // APP_ORIGIN=http://localhost:5173. Open the CRM at exactly that URL.
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:3210',
      '/v1': 'http://127.0.0.1:3210',
      '/widget': 'http://127.0.0.1:3210',
    },
  },
});
