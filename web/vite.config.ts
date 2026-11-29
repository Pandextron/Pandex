import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// VITE_BASE lets the same build run at a domain root or under /<repo>/ on GitHub Pages.
export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  plugins: [react()],
  build: {
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks: {
          tron: ['tronweb'],
          wallets: ['@tronweb3/tronwallet-adapters'],
          charts: ['lightweight-charts'],
        },
      },
    },
  },
});
