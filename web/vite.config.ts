import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// VITE_BASE lets the same build run at a domain root or under /<repo>/ on GitHub Pages.
export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  plugins: [react()],
  // No manual chunk splitting: wallet adapters must evaluate after src/polyfills.ts.
  build: {
    chunkSizeWarningLimit: 4000,
  },
});
