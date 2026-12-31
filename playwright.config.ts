import { defineConfig } from '@playwright/test';

// E2E-тесты загружают распакованное расширение в Chromium из Playwright (channel: 'chromium',
// headless) и работают только с локальным сервером на *.localhost — реальные сайты не используются.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  globalSetup: './tests/e2e/global-setup.ts',
  // Каждый тест запускает собственный браузер с чистым профилем.
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
});
