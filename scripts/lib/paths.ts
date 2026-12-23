import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Корень репозитория. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SRC_DIR = join(ROOT, 'src');

/** Метаданные Finder и AppleDouble могут появиться в любом каталоге на macOS. */
export function isMacMetadata(name: string): boolean {
  return name === '.DS_Store' || name.startsWith('._');
}

/** Все файлы каталога, включая вложенные; у несуществующего каталога файлов нет. */
export function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile() && isMacMetadata(entry.name)) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
}

const manifest = JSON.parse(readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8')) as {
  minimum_chrome_version: string;
};
/** Цель сборки esbuild — минимальная версия Chrome из манифеста. */
export const ESBUILD_TARGET = `chrome${manifest.minimum_chrome_version}`;
