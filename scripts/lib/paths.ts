import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Корень репозитория. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SRC_DIR = join(ROOT, 'src');

const manifest = JSON.parse(readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8')) as {
  minimum_chrome_version: string;
};
/** Цель сборки esbuild — минимальная версия Chrome из манифеста. */
export const ESBUILD_TARGET = `chrome${manifest.minimum_chrome_version}`;
