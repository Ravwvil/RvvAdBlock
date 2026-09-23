import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Корень репозитория. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SRC_DIR = join(ROOT, 'src');
