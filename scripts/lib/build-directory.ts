// Сначала собираем и проверяем расширение в отдельной папке. Обновление рабочей
// папки занимает два переименования, и ошибка конвертера не ломает установленную версию.
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export async function buildDirectory(
  destination: string,
  workDir: string,
  generate: (dir: string) => void | Promise<void>,
): Promise<void> {
  mkdirSync(workDir, { recursive: true });
  const stage = mkdtempSync(join(workDir, 'stage-'));
  const next = join(stage, 'next');
  const previous = join(stage, 'previous');
  let keepBackup = false;
  try {
    mkdirSync(next);
    await generate(next);
    if (existsSync(destination)) renameSync(destination, previous);
    try {
      renameSync(next, destination);
    } catch (error) {
      if (existsSync(previous)) {
        try {
          renameSync(previous, destination);
        } catch (restoreError) {
          keepBackup = true;
          throw new AggregateError(
            [error, restoreError],
            `Предыдущая сборка сохранена в ${previous}`,
            { cause: restoreError },
          );
        }
      }
      throw error;
    }
  } finally {
    if (!keepBackup) rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
  }
}
