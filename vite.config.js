import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({
  define: { __BUILD__: JSON.stringify(process.env.BUILD_ID || 'dev') },
  build: { outDir: 'dist', target: 'es2022', rollupOptions: { input: { lab: resolve(import.meta.dirname, 'index.html'), check: resolve(import.meta.dirname, 'check.html'), drive: resolve(import.meta.dirname, 'drive.html') } } },
});
