// Реклама в плеере YouTube: где и когда работает встроенный скрипт (src/youtube/) и когда вместо
// него действуют правила uBlock Origin из списков.
import { isSameOrSubdomain } from './domain.ts';
import type { FilterListId } from './filter-lists.ts';
import { restrictToSites } from './site-scope.ts';
import type { Settings } from './settings.ts';

/** id динамического content script (не должен начинаться с «_»). */
export const YOUTUBE_SCRIPT_ID = 'youtube-player-ads';
/** Файл скрипта в сборке. */
export const YOUTUBE_SCRIPT_FILE = 'youtube.js';

/**
 * Хосты тестовой страницы: их подставляет только сборка профиля e2e (esbuild define).
 * В продакшен-сборке и в unit-тестах идентификатор не определён.
 */
declare const RVV_E2E_YOUTUBE_DOMAINS: readonly string[] | undefined;
const TEST_DOMAINS: readonly string[] =
  typeof RVV_E2E_YOUTUBE_DOMAINS === 'undefined' ? [] : RVV_E2E_YOUTUBE_DOMAINS;

/** Домены плеера YouTube (включая поддомены: www, m, music; встроенный плеер /embed/). */
export const YOUTUBE_DOMAINS: readonly string[] = [
  'youtube.com',
  'youtube-nocookie.com',
  ...TEST_DOMAINS,
];

/**
 * Списки uBlock Origin. В режиме «правила из списков» на YouTube выполняются скриптлеты только
 * этих списков — так же, как в самом uBO; правила других списков для YouTube писались под другие
 * блокировщики и вместе с ними не проверялись.
 */
export const YOUTUBE_RULE_LISTS: readonly FilterListId[] = [
  'ublock',
  'ublockfixes',
  'ublockunbreak',
  'ublockprivacy',
];

/**
 * Выполняются ли скриптлеты списка list на доменах YouTube. Пока там работает встроенный скрипт
 * или реклама в плеере не убирается вовсе, скриптлеты списков на YouTube не выполняются: два
 * способа перехватывали бы одно и то же.
 */
export function youtubeRulesFrom(
  settings: Pick<Settings, 'youtubeAds' | 'youtubeFromLists'>,
  list: FilterListId,
): boolean {
  return settings.youtubeAds && settings.youtubeFromLists && YOUTUBE_RULE_LISTS.includes(list);
}

/**
 * Хосты основного сайта: только там YouTube борется с блокировщиками, и только там работают
 * приёмы против этого (как в правилах uBO для www.youtube.com). На m., music. и встроенном
 * плеере youtube-nocookie.com рекламу убирает разбор JSON.
 */
export const YOUTUBE_WWW_HOSTS: readonly string[] = [
  'www.youtube.com',
  ...TEST_DOMAINS.map((domain) => `www.${domain}`),
];

/**
 * Домены YouTube, плееры которых есть на странице, но скрипт в них не работает: в режиме
 * «selected» он регистрируется только для включённых сайтов (см. youtubeScript). hosts — хосты
 * фреймов страницы. Пустой список — подсказывать пользователю нечего. С правилами из списков
 * подсказка не нужна: во фрейм другого сайта во включённой вкладке бандлы внедряет service worker.
 */
export function uncoveredYoutubeDomains(
  settings: Settings,
  hosts: readonly string[],
  domains: readonly string[] = YOUTUBE_DOMAINS,
): string[] {
  if (!settings.enabled || !settings.youtubeAds || settings.youtubeFromLists) return [];
  if (settings.mode !== 'selected') return [];
  const covered = restrictToSites(domains, settings.sites);
  const uncovered = new Set<string>();
  for (const host of hosts) {
    const domain = domains.find((d) => isSameOrSubdomain(host, d));
    if (domain && !covered.some((c) => isSameOrSubdomain(host, c))) uncovered.add(domain);
  }
  return [...uncovered].sort();
}

/** Шаблоны отсортированы: в таком порядке их возвращает getRegisteredContentScripts. */
const patterns = (hosts: readonly string[]): string[] => hosts.map((h) => `*://*.${h}/*`).sort();

/**
 * Регистрация скрипта для текущих настроек или null, если скрипт не нужен: защита выключена,
 * выключена настройка, вместо скрипта выбраны правила из списков или весь YouTube в белом списке. Записи белого списка для поддоменов
 * (например, music.youtube.com) исключаются через excludeMatches.
 *
 * Белый список проверяется по адресу самого плеера: во встроенном плеере на сайте из белого
 * списка скрипт работает, пока в белом списке нет youtube.com.
 *
 * В режиме «selected» скрипт регистрируется, только если YouTube (или его поддомен) есть среди
 * включённых сайтов: по той же причине во встроенном плеере на другом включённом сайте он
 * не работает, пока не включён сам youtube.com.
 */
export function youtubeScript(
  settings: Settings,
  domains: readonly string[] = YOUTUBE_DOMAINS,
): chrome.scripting.RegisteredContentScript | null {
  if (!settings.enabled || !settings.youtubeAds || settings.youtubeFromLists) return null;
  if (settings.mode === 'selected') {
    const hosts = restrictToSites(domains, settings.sites);
    if (hosts.length === 0) return null;
    return {
      id: YOUTUBE_SCRIPT_ID,
      js: [YOUTUBE_SCRIPT_FILE],
      matches: patterns(hosts),
      excludeMatches: [],
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
      persistAcrossSessions: true,
    };
  }
  const active = domains.filter(
    (domain) => !settings.allowlist.some((entry) => isSameOrSubdomain(domain, entry)),
  );
  if (active.length === 0) return null;
  const excluded = settings.allowlist.filter((entry) =>
    active.some((domain) => isSameOrSubdomain(entry, domain)),
  );
  return {
    id: YOUTUBE_SCRIPT_ID,
    js: [YOUTUBE_SCRIPT_FILE],
    matches: patterns(active),
    excludeMatches: patterns(excluded),
    runAt: 'document_start',
    allFrames: true,
    world: 'MAIN',
    persistAcrossSessions: true,
  };
}
