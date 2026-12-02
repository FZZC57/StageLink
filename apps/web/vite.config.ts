import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const envDir = fileURLToPath(new URL('../../', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, '');
  const backend = 'http://127.0.0.1:' + (process.env.PORT ?? env.PORT ?? '3000');
  return {
    plugins: [react()],
    envDir,
    server: {
      host: process.env.HOST ?? env.HOST ?? '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': { target: backend },
        '/ws': { target: backend, ws: true },
      },
    },
  };
});
