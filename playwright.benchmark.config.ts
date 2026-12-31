import { defineConfig } from '@playwright/test';

// Обычный прогон выбирает только *.spec.ts. Замеры запускаются отдельно на dist-e2e/.
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: process.env.RVV_BENCH_STREAM === '1' ? '**/benchmark-stream.ts' : '**/benchmark.ts',
  workers: 1,
  reporter: 'list',
  outputDir: 'build/benchmark-results',
});
