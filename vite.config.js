import { defineConfig } from 'vite';
export default defineConfig({
  define: { __BUILD__: JSON.stringify(process.env.BUILD_ID || 'dev') },
  build: { outDir: 'dist', target: 'es2022' },
});
