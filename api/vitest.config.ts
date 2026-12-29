import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 40_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://clientsphere:clientsphere@localhost:5432/clientsphere_test',
      INTELLIGENCE_URL: process.env.INTELLIGENCE_URL ?? 'http://127.0.0.1:8000',
    },
  },
});
