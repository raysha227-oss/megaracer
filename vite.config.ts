import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    assetsInlineLimit: 100000,
    target: 'es2020',
  },
  server: {
    port: 5173,
    host: true,
  },
});
