import { defineConfig } from 'vitest/config';

// Unit tests for code that doesn't need a browser: src/**/*.test.ts.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
