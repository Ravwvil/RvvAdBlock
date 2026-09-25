import { defineConfig } from '@playwright/test';

// E2E-тесты загружают распакованное расширение в Chromium из Playwright (channel: 'chromium',
// headless) и работают только с локальным сервером на *.localhost — реальные сайты не используются.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  globalSetup: './tests/e2e/global-setup.ts',
  // Каждый тест запускает собственный браузер с чистым профилем.
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results',
});
