import { defineConfig } from 'vite';

export default defineConfig({
  // relative asset paths: the artifact viewer serves the page below a path of its own, not at the site root
  base: './',
  // whole cities are worked out in many of them: on a busy machine the usual 5 s is too little
  test: { include: ['tests/**/*.test.ts'], testTimeout: 20_000 },
});
