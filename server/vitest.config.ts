import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./test/globalSetup.ts'],
    env: {
      NODE_ENV: 'test',
      MONGODB_URI: 'mongodb://set-by-tests',
      JWT_SECRET: 'test-only-secret-that-is-at-least-32-characters',
      LOG_LEVEL: 'silent',
    },
    testTimeout: 30_000,
    hookTimeout: 180_000,
  },
});
