import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './media-e2e', outputDir: './media-test-results', workers: 1, timeout: 120000,
  use: { baseURL: process.env.LIVE_MEDIA_URL || 'http://localhost:3000', trace: 'retain-on-failure', launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] } }
});
