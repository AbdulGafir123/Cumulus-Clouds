import { defineConfig } from 'vite';
export default defineConfig({
  server: { host: '0.0.0.0', allowedHosts: ['.e2b.app'], port: 3000 },
  preview: { host: '0.0.0.0', allowedHosts: ['.e2b.app'] },
  build: { rollupOptions: { output: { manualChunks: { three: ['three', 'three/addons/controls/OrbitControls.js'] } } } },
});
