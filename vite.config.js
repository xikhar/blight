import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // relative asset paths: the build works from any folder (GitHub Pages serves it under /<repo>/)
  server: { port: 5190 },
  preview: { port: 5190 },
  build: { target: 'es2022' },
});
