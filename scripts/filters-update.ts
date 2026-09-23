// Скачивает встроенные списки фильтров в filters/raw/ и запускает конвертацию.
// Сеть используется ТОЛЬКО здесь, на этапе сборки; расширение ничего не скачивает в рантайме.
// Учитывает HTTPS_PROXY / NO_PROXY.
//   node scripts/filters-update.ts [--only=<id>]
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { FILTER_LISTS } from '../src/shared/filter-lists.ts';
import { collectRegexCandidates, runConversion } from './lib/convert-lists.ts';
import { download } from './lib/download.ts';
import { ROOT } from './lib/paths.ts';
import { parseListHeader, type RawListMeta } from './lib/raw-lists.ts';
import { verifyRegexesInChromium, writeRegexSupport } from './lib/regex-support.ts';

const RAW_DIR = join(ROOT, 'filters', 'raw');
const MIN_LINES = 1000;
const BOM = String.fromCharCode(0xfeff);

const { values } = parseArgs({ options: { only: { type: 'string' } } });
const lists = FILTER_LISTS.filter((l) => !values.only || l.id === values.only);
if (lists.length === 0) throw new Error(`Неизвестный список: ${values.only}`);

mkdirSync(RAW_DIR, { recursive: true });

for (const list of lists) {
  process.stdout.write(`Скачиваю ${list.title}: ${list.sourceUrl} … `);
  const { bytes, finalUrl } = await download(list.sourceUrl);
  const decoded = bytes.toString('utf8');
  const text = decoded.startsWith(BOM) ? decoded.slice(1) : decoded;

  // Защита от сохранения HTML-страницы ошибки или обрезанного файла вместо списка.
  if (!text.startsWith('[Adblock Plus')) {
    throw new Error(
      `${finalUrl}: ответ не похож на список фильтров (нет заголовка [Adblock Plus])`,
    );
  }
  const lineCount = text.split('\n').length;
  if (lineCount < MIN_LINES) {
    throw new Error(`${finalUrl}: подозрительно мало строк (${lineCount})`);
  }

  const header = parseListHeader(text);
  const meta: RawListMeta = {
    id: list.id,
    title: list.title,
    sourceUrl: finalUrl,
    downloadedAt: new Date().toISOString(),
    version: header.get('version') ?? null,
    lastModified: header.get('last modified') ?? null,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    license: list.license,
  };
  writeFileSync(join(RAW_DIR, `${list.id}.txt`), bytes);
  writeFileSync(join(RAW_DIR, `${list.id}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  console.log(`${lineCount} строк, версия ${meta.version ?? '—'}`);
}

// Проверяем regex-правила в настоящем Chromium: лимит памяти RE2 статически не предсказать.
const candidates = collectRegexCandidates('prod');
process.stdout.write(`Проверяю ${candidates.length} regex-правил в Chromium … `);
const verified = await verifyRegexesInChromium(candidates);
if (verified) {
  writeRegexSupport(RAW_DIR, {
    checkedAt: new Date().toISOString(),
    browser: verified.browser,
    results: verified.results,
  });
  const failed = Object.values(verified.results).filter((v) => !v.supported).length;
  console.log(`${verified.browser}: поддерживается ${candidates.length - failed}, нет — ${failed}`);
} else {
  console.warn(
    'Chromium недоступен (выполните `npx playwright install chromium`). ' +
      'Непроверенные regex-правила не попадут в сборку.',
  );
}

// Сразу конвертируем, чтобы увидеть отчёт и проверить лимиты DNR.
runConversion({ profile: 'prod', outDir: join(ROOT, 'build', 'generated') });
