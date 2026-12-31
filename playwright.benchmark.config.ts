import { defineConfig } from '@playwright/test';

// Обычный прогон выбирает только *.spec.ts. Замеры запускаются отдельно на dist-e2e/.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/benchmark.ts',
  workers: 1,
  reporter: 'list',
  outputDir: 'build/benchmark-results',
});
