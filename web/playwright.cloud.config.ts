import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './cloud-e2e', outputDir: './cloud-test-results', workers: 1, timeout: 120000,
  use: { baseURL: 'http://localhost:3108', trace: 'retain-on-failure', launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] } },
  webServer: {
    command: 'node ../server.js', url: 'http://localhost:3108/health', reuseExistingServer: false,
    env: { NODE_ENV: 'test', PORT: '3108', DATABASE_URL: 'postgres://localhost:5432/vivent_cloud_test', REDIS_URL: 'redis://localhost:6379/13', MEDIA_PROVIDER: 'livekit', LIVEKIT_URL: 'ws://localhost:7880', LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'secret', INITIAL_ADMIN_EMAIL: 'cloud-admin@example.test', INITIAL_ADMIN_PASSWORD: 'Cloud integration admin password!' }
  }
});
