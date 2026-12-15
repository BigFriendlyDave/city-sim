import { defineConfig } from 'vite';

export default defineConfig({
  // relative asset paths: the artifact viewer serves the page below a path of its own, not at the site root
  base: './',
  test: { include: ['tests/**/*.test.ts'] },
});
