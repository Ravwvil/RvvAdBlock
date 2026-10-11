// Скачивает встроенные списки фильтров в filters/raw/, код uBO в vendor/ubo/, код AdGuard
// Scriptlets в vendor/adguard/, список публичных суффиксов в vendor/psl/ и запускает конвертацию. Сеть используется ТОЛЬКО здесь, на этапе
// сборки; расширение ничего не скачивает в рантайме.
// Директивы !#include разворачиваются сразу (см. lib/includes.ts). Учитывает HTTPS_PROXY / NO_PROXY.
//   node scripts/filters-update.ts [--only=<id списка>|psl|adguard|regex]
// --only=regex ничего не скачивает: заново проверяет regex уже скачанных списков (нужно, когда
// конвертер начал понимать новые фильтры с regex-адресом).
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { FILTER_LISTS } from '../src/shared/filter-lists.ts';
import { collectRegexCandidates, runConversion } from './lib/convert-lists.ts';
import { download } from './lib/download.ts';
import { expandIncludes, type TextFetcher } from './lib/includes.ts';
import { updateAdguardVendor } from './lib/adguard-vendor.ts';
import { ROOT } from './lib/paths.ts';
import { updatePslVendor } from './lib/psl.ts';
import { listTextProblem, parseListHeader, type RawListMeta } from './lib/raw-lists.ts';
import { verifyRegexesInChromium, writeRegexSupport } from './lib/regex-support.ts';
import { updateUboVendor } from './lib/ubo-vendor.ts';
import { updateYoutubeRules, YOUTUBE_RULES_FILE } from './lib/youtube-rules.ts';

const RAW_DIR = join(ROOT, 'filters', 'raw');
const BOM = String.fromCharCode(0xfeff);

const { values } = parseArgs({ options: { only: { type: 'string' } } });

// Список публичных суффиксов: вместе со всем остальным или отдельно (--only=psl).
if (!values.only || values.only === 'psl') {
  process.stdout.write('Обновляю список публичных суффиксов в vendor/psl … ');
  const psl = await updatePslVendor(async (url) => (await download(url)).bytes);
  console.log(
    psl.previous === psl.meta.version
      ? `версия ${psl.meta.version ?? '—'} (не изменилась)`
      : `версия ${psl.meta.version ?? '—'} (была ${psl.previous ?? '—'})`,
  );
  if (values.only === 'psl') process.exit(0);
}

/** Код AdGuard Scriptlets — последний релиз, sha256 в vendor/adguard/meta.json. */
async function updateAdguard(): Promise<void> {
  process.stdout.write('Обновляю код AdGuard Scriptlets в vendor/adguard … ');
  const adguard = await updateAdguardVendor(async (url) => (await download(url)).bytes);
  console.log(
    adguard.previous === adguard.meta.version
      ? `версия ${adguard.meta.version} (не изменилась)`
      : `версия ${adguard.meta.version} (была ${adguard.previous ?? '—'}), файлов: ${Object.keys(adguard.meta.files).length}`,
  );
}
if (values.only === 'adguard') {
  await updateAdguard();
  process.exit(0);
}

const lists = FILTER_LISTS.filter(
  (l) => values.only !== 'regex' && (!values.only || l.id === values.only),
);
if (lists.length === 0 && values.only !== 'regex') {
  throw new Error(`Неизвестный список: ${values.only}`);
}

mkdirSync(RAW_DIR, { recursive: true });

const fetchText: TextFetcher = async (url) => {
  const { bytes, finalUrl } = await download(url);
  const decoded = bytes.toString('utf8');
  return { text: decoded.startsWith(BOM) ? decoded.slice(1) : decoded, finalUrl };
};

for (const list of lists) {
  process.stdout.write(`Скачиваю ${list.title}: ${list.sourceUrl} … `);
  const { text, finalUrl } = await fetchText(list.sourceUrl);
  const problem = listTextProblem(text);
  if (problem) throw new Error(`${finalUrl}: ответ не похож на список фильтров (${problem})`);

  const expanded = await expandIncludes(text, finalUrl, fetchText);
  const bytes = Buffer.from(expanded.text, 'utf8');
  // Заголовок — только из самого списка, не из включаемых файлов.
  const header = parseListHeader(text);
  const meta: RawListMeta = {
    id: list.id,
    title: list.title,
    sourceUrl: finalUrl,
    downloadedAt: new Date().toISOString(),
    version: header.get('version') ?? null,
    lastModified: header.get('last modified') ?? header.get('timeupdated') ?? null,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    license: list.license,
    ...(expanded.includes.length > 0 ? { includes: expanded.includes } : {}),
  };
  writeFileSync(join(RAW_DIR, `${list.id}.txt`), bytes);
  writeFileSync(join(RAW_DIR, `${list.id}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  const lineCount = expanded.text.split('\n').length;
  const included =
    expanded.includes.length > 0 ? `, включено файлов: ${expanded.includes.length}` : '';
  console.log(`${lineCount} строк, версия ${meta.version ?? '—'}${included}`);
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

if (values.only === 'regex') {
  await runConversion({ profile: 'prod', outDir: join(ROOT, 'build', 'generated') });
  process.exit(0);
}

// Код uBO (скриптлеты, заглушки для $redirect) — последний релиз, sha256 в vendor/ubo/meta.json.
process.stdout.write('Обновляю код uBlock Origin в vendor/ubo … ');
const ubo = await updateUboVendor(async (url) => (await download(url)).bytes);
console.log(
  ubo.previous === ubo.meta.version
    ? `версия ${ubo.meta.version} (не изменилась)`
    : `версия ${ubo.meta.version} (была ${ubo.previous ?? '—'}), файлов: ${Object.keys(ubo.meta.files).length}`,
);

await updateAdguard();

// Сразу конвертируем, чтобы увидеть отчёт и проверить лимиты DNR.
await runConversion({ profile: 'prod', outDir: join(ROOT, 'build', 'generated') });

// Приёмы uBO для YouTube (+js) расширение повторяет вручную в src/youtube/ — сообщаем, если они изменились.
const youtube = updateYoutubeRules(RAW_DIR);
if (youtube.added > 0 || youtube.removed > 0) {
  console.warn(
    `\nВнимание: uBlock Origin изменил правила для YouTube (+${youtube.added} / −${youtube.removed}).\n` +
      `Сверьте src/youtube/ с новыми правилами: git diff filters/raw/${YOUTUBE_RULES_FILE}`,
  );
}
