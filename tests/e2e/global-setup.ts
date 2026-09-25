// Перед e2e-тестами собираем обе версии расширения:
// dist-e2e/ — с фикстурными списками (tests/e2e/fixtures/filters), dist/ — продакшен-сборка.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export default function globalSetup(): void {
  const root = join(import.meta.dirname, '..', '..');
  for (const args of [['--profile=e2e'], ['--profile=prod']]) {
    execFileSync(process.execPath, [join(root, 'scripts', 'build.ts'), ...args], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
}
