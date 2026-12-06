// Скачивает встроенные списки фильтров в filters/raw/, код uBO в vendor/ubo/, код AdGuard
// Scriptlets в vendor/adguard/, список публичных суффиксов в vendor/psl/ и запускает конвертацию.
// Сеть используется ТОЛЬКО здесь, на этапе сборки; расширение ничего не скачивает в рантайме.
// Директивы !#include разворачиваются сразу (см. lib/includes.ts). Учитывает HTTPS_PROXY / NO_PROXY.
//   node scripts/filters-update.ts [--only=<id списка>|psl|ubo|adguard|regex]
// Без --only выполняются все шаги. С --only — только названная часть (см. PLANS).
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { FILTER_LISTS, type FilterListDefinition } from '../src/shared/filter-lists.ts';
import { updateAdguardVendor } from './lib/adguard-vendor.ts';
import { collectRegexCandidates, runConversion } from './lib/convert-lists.ts';
import { download } from './lib/download.ts';
import { expandIncludes, type TextFetcher } from './lib/includes.ts';
import { ROOT } from './lib/paths.ts';
import { updatePslVendor } from './lib/psl.ts';
import { listTextProblem, writeRawList } from './lib/raw-lists.ts';
import {
  readRegexSupport,
  regexKey,
  verifyRegexesInChromium,
  writeRegexSupport,
} from './lib/regex-support.ts';
import { updateUboVendor } from './lib/ubo-vendor.ts';
import { updateYoutubeRules, YOUTUBE_RULES_FILE } from './lib/youtube-rules.ts';

const RAW_DIR = join(ROOT, 'filters', 'raw');
const BOM = String.fromCharCode(0xfeff);

const fetchBytes = async (url: string): Promise<Buffer> => (await download(url)).bytes;
const fetchText: TextFetcher = async (url) => {
  const { bytes, finalUrl } = await download(url);
  const decoded = bytes.toString('utf8');
  return { text: decoded.startsWith(BOM) ? decoded.slice(1) : decoded, finalUrl };
};

/** «версия 1.2 (была 1.1)» — что изменилось в каталоге vendor/. */
function versionNote(version: string | null, previous: string | null): string {
  const name = version ?? '—';
  return previous === version
    ? `версия ${name} (не изменилась)`
    : `версия ${name} (была ${previous ?? '—'})`;
}

async function updatePsl(): Promise<void> {
  process.stdout.write('Обновляю список публичных суффиксов в vendor/psl … ');
  const psl = await updatePslVendor(fetchBytes);
  console.log(versionNote(psl.meta.version, psl.previous));
}

/** Код uBO (скриптлеты, заглушки для $redirect) — последний релиз, sha256 в vendor/ubo/meta.json. */
async function updateUbo(): Promise<void> {
  process.stdout.write('Обновляю код uBlock Origin в vendor/ubo … ');
  const ubo = await updateUboVendor(fetchBytes);
  console.log(versionNote(ubo.meta.version, ubo.previous));
}

/** Код AdGuard Scriptlets — последний релиз, sha256 в vendor/adguard/meta.json. */
async function updateAdguard(): Promise<void> {
  process.stdout.write('Обновляю код AdGuard Scriptlets в vendor/adguard … ');
  const adguard = await updateAdguardVendor(fetchBytes);
  console.log(versionNote(adguard.meta.version, adguard.previous));
}

async function downloadLists(lists: readonly FilterListDefinition[]): Promise<void> {
  for (const list of lists) {
    // Собственный список лежит в репозитории — скачивать нечего.
    if (list.custom) continue;
    process.stdout.write(`Скачиваю ${list.title}: ${list.sourceUrl} … `);
    const { text, finalUrl } = await fetchText(list.sourceUrl);
    const problem = listTextProblem(text);
    if (problem) throw new Error(`${finalUrl}: ответ не похож на список фильтров (${problem})`);
    const expanded = await expandIncludes(text, finalUrl, fetchText);
    // Заголовок — только из самого списка, не из включаемых файлов.
    const meta = writeRawList(RAW_DIR, list, expanded.text, {
      finalUrl,
      headerOf: text,
      includes: expanded.includes,
    });
    const included =
      expanded.includes.length > 0 ? `, включено файлов: ${expanded.includes.length}` : '';
    console.log(
      `${expanded.text.split('\n').length} строк, версия ${meta.version ?? '—'}${included}`,
    );
  }
}

/** Проверяет regex-правила в настоящем Chromium: лимит памяти RE2 статически не предсказать. */
async function verifyRegexes(): Promise<void> {
  const candidates = collectRegexCandidates('prod');
  process.stdout.write(`Проверяю ${candidates.length} regex-правил в Chromium … `);
  const verified = await verifyRegexesInChromium(candidates);
  if (!verified) {
    // Без проверки новые regex выпадут из сборки — молча терять правила нельзя. Если проверять
    // нечего (всё уже в regex-support.json), обновление продолжается.
    const known = readRegexSupport(RAW_DIR)?.results ?? {};
    const unverified = candidates.filter((check) => !(regexKey(check) in known));
    if (unverified.length > 0) {
      throw new Error(
        'Chromium недоступен (выполните `npx playwright install chromium`): ' +
          `${unverified.length} regex-правил не проверены, сборка потеряла бы их. Первый: ` +
          `${unverified[0]?.regex}`,
      );
    }
    console.warn('Chromium недоступен, но новых regex-правил нет — проверка не нужна.');
    return;
  }
  writeRegexSupport(RAW_DIR, {
    checkedAt: new Date().toISOString(),
    browser: verified.browser,
    results: verified.results,
  });
  const failed = Object.values(verified.results).filter((v) => !v.supported).length;
  console.log(`${verified.browser}: поддерживается ${candidates.length - failed}, нет — ${failed}`);
}

/** Конвертация сразу после обновления: виден отчёт и проверены лимиты DNR. */
async function convert(): Promise<void> {
  await runConversion({ profile: 'prod', outDir: join(ROOT, 'build', 'generated') });
}

/** Приёмы uBO для YouTube встроенный скрипт повторяет вручную — сообщаем, если они изменились. */
function trackYoutubeRules(): void {
  const youtube = updateYoutubeRules(RAW_DIR);
  if (youtube.added > 0 || youtube.removed > 0) {
    console.warn(
      `\nВнимание: uBlock Origin изменил правила для YouTube (+${youtube.added} / −${youtube.removed}).\n` +
        `Сверьте src/youtube/ с новыми правилами: git diff filters/raw/${YOUTUBE_RULES_FILE}`,
    );
  }
}

type Step = () => Promise<void> | void;

/** Шаги после изменения списков: проверка regex, конвертация, правила для YouTube. */
const afterLists: readonly Step[] = [verifyRegexes, convert, trackYoutubeRules];

/**
 * Что делает каждое значение --only. Обновление чужого кода в vendor/ списки не трогает, и
 * наоборот: обновление одного списка не меняет vendor/.
 */
const PLANS: Readonly<Record<string, readonly Step[] | undefined>> = {
  psl: [updatePsl],
  ubo: [updateUbo],
  adguard: [updateAdguard],
  // Заново проверить regex уже скачанных списков, ничего не скачивая: нужно, когда конвертер
  // начал понимать новые фильтры с regex-адресом.
  regex: [verifyRegexes, convert],
};

const { values } = parseArgs({ options: { only: { type: 'string' } } });
const { only } = values;

let plan: readonly Step[];
if (only === undefined) {
  plan = [updatePsl, () => downloadLists(FILTER_LISTS), updateUbo, updateAdguard, ...afterLists];
} else if (Object.hasOwn(PLANS, only) && PLANS[only]) {
  plan = PLANS[only];
} else {
  const list = FILTER_LISTS.find((candidate) => candidate.id === only);
  if (!list) throw new Error(`Неизвестное значение --only: ${only}`);
  if (list.custom) {
    console.log(`Список «${list.title}» лежит в репозитории и не скачивается.`);
    process.exit(0);
  }
  plan = [() => downloadLists([list]), ...afterLists];
}
for (const step of plan) await step();
