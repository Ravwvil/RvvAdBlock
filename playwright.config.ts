import { defineConfig } from '@playwright/test';

// E2E работают только с локальным сервером на *.localhost. По умолчанию запускается
// Chromium из Playwright, для проверки совместимости можно указать RVV_TEST_CHROME.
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
