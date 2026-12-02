import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/{integration,domain}/**/*.test.ts'],
    testTimeout: 15_000,
  },
});
