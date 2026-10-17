// Конвертирует уже скачанные списки (filters/raw/) без обращения к сети и печатает отчёт.
import { join } from 'node:path';
import { runConversion } from './lib/convert-lists.ts';
import { ROOT } from './lib/paths.ts';

await runConversion({ profile: 'prod', outDir: join(ROOT, 'build', 'generated') });
