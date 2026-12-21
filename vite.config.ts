import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { localSaveMiddlewarePlugin } from './src/server/saveMiddleware';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const isSingleFile = process.env.SINGLEFILE === '1';

export default defineConfig({
  base: isSingleFile ? './' : '/',
  plugins: [
    vue(),
    ...(isSingleFile ? [viteSingleFile()] : [localSaveMiddlewarePlugin(projectRoot)]),
  ],
  build: isSingleFile
    ? {
        outDir: 'dist-single',
        emptyOutDir: true,
        assetsInlineLimit: 100_000_000,
        cssCodeSplit: false,
      }
    : {
        outDir: 'dist',
        emptyOutDir: true,
      },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
