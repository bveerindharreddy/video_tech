import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 60000,
  use: { baseURL: 'http://127.0.0.1:3107', trace: 'retain-on-failure' },
  webServer: {
    command: 'node ../server.js',
    url: 'http://127.0.0.1:3107/health',
    reuseExistingServer: false,
    env: {
      NODE_ENV: 'test', PORT: '3107',
      DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgres://localhost:5432/vivent_browser_test',
      REDIS_URL: process.env.TEST_REDIS_URL || 'redis://localhost:6379/14',
      BOOTSTRAP_PUBLISHER_API_KEY: 'browser-test-publisher-key'
    }
  }
});
