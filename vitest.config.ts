import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['engine/src/**/*.test.ts', 'server/src/**/*.test.ts'],
    // Starting programs (Git above all) is several times slower on Windows.
    testTimeout: process.platform === 'win32' ? 180_000 : 60_000,
    hookTimeout: 60_000,
    pool: 'forks',
  },
});
