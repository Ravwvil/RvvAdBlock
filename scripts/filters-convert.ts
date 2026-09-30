// Конвертирует уже скачанные списки (filters/raw/) без обращения к сети и печатает отчёт.
//   node scripts/filters-convert.ts [--profile=prod|e2e] [--out=build/generated]
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { runConversion } from './lib/convert-lists.ts';
import { ROOT } from './lib/paths.ts';

const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'prod' },
    out: { type: 'string' },
  },
});
if (values.profile !== 'prod' && values.profile !== 'e2e') {
  throw new Error(`Неизвестный профиль: ${values.profile}`);
}
await runConversion({
  profile: values.profile,
  outDir: join(ROOT, values.out ?? join('build', 'generated')),
});
