// Перед e2e-тестами собираем обе версии расширения:
// dist-e2e/ — с фикстурами, build/e2e-prod/ — со списками из репозитория.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export default function globalSetup(): void {
  const root = join(import.meta.dirname, '..', '..');
  for (const args of [['--profile=e2e'], ['--profile=prod', '--test-output']]) {
    execFileSync(process.execPath, [join(root, 'scripts', 'build.ts'), ...args], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
}
