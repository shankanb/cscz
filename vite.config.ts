import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  // In dev, forward websocket traffic to the game server (npm run server, port 3000).
  server: { host: true, port: 5173, proxy: { '/ws': { target: 'ws://localhost:3000', ws: true } } },
  build: { outDir: '../dist/client', emptyOutDir: true },
});
