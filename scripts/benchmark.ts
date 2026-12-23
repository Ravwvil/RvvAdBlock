// Микротест подбора шаблонов по реальным метаданным сборки. Только локальные файлы.
// Время загрузки страницы и вызовов API браузера сюда не входит.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_ALLOWLIST_ENTRIES } from '../src/shared/allowlist.ts';
import { prepareSuffixList, PSL_PATH, type SuffixListFile } from '../src/shared/psl.ts';
import {
  SCRIPTLETS_META_PATH,
  scriptletRegistrations,
  type ScriptletsMeta,
} from '../src/shared/scriptlets.ts';
import { defaultSettings, type Settings } from '../src/shared/settings.ts';
import { ROOT } from './lib/paths.ts';
import { sha256 } from './lib/vendor.ts';

const read = (file: string): unknown => JSON.parse(readFileSync(join(ROOT, 'dist', file), 'utf8'));
const meta = read(SCRIPTLETS_META_PATH) as ScriptletsMeta;
const suffixes = prepareSuffixList(read(PSL_PATH) as SuffixListFile);
const sample = [
  'vk.com',
  'youtube.com',
  'aniliberty.top',
  'music.yandex.ru',
  'animego.me',
  'ok.ru',
];
const large = Array.from(
  { length: MAX_ALLOWLIST_ENTRIES },
  (_, i) => sample[i] ?? `site-${i}.example`,
);

function measure(settings: Settings) {
  const run = () => scriptletRegistrations(meta, settings, [], suffixes);
  const registrations = run();
  const times = Array.from({ length: 7 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  return {
    режим: settings.mode,
    сайтов: settings.mode === 'selected' ? settings.sites.length : settings.allowlist.length,
    регистраций: registrations.length,
    'медиана, мс': times[3]?.toFixed(2),
    'SHA-256 результата': sha256(Buffer.from(JSON.stringify(registrations))).slice(0, 16),
  };
}

const defaults = defaultSettings();
console.table([
  measure({ ...defaults, sites: sample }),
  measure({ ...defaults, mode: 'all' }),
  measure({ ...defaults, sites: large }),
  measure({ ...defaults, mode: 'all', allowlist: large }),
]);
