// Бандлы скриптлетов (scriptlets/meta.json в пакете) и их регистрация как content scripts.
// Бандл — код скриптлетов (uBlock Origin, AdGuard Scriptlets) и таблица вызовов для части хостов одного списка в одном мире
// (MAIN — мир страницы, ISOLATED — изолированный мир расширения). Chrome внедряет его на
// document_start, до скриптов страницы, только на хостах бандла.
//
// Правила с entity («site.*»), выражением вместо домена («/…/») и «host>>» в шаблоны регистрации
// не выражаются. Их бандлы (dynamic)
// service worker внедряет по запросу content script, когда хост документа подходит, и
// запоминает хост: со следующего визита бандл зарегистрирован и на нём (HostPairs).
//
// Подходит ли хост под entity, service worker решает по списку публичных суффиксов. Вызовы на
// странице выбирает сам бандл, а списка у него нет, поэтому перед бандлом выполняется его
// скрипт-помощник «<бандл>.pslN.js»: он сообщает длину публичного суффикса хоста (N меток).
// Помощники у каждого бандла свои: один и тот же файл content script Chrome выполняет во фрейме
// только один раз, даже если он указан в нескольких регистрациях (и в разных мирах).
import { findAllowlistEntry, indexSites, isSiteProtected } from './site-scope.ts';
import { hostnameChain, isIpAddress, isPatternKey, matchesPattern } from './domain.ts';
import type { FilterListId } from './filter-lists.ts';
import { entitySuffixLabels, hostKeys, type SuffixList } from './psl.ts';
import type { HostPairs } from './host-pairs.ts';
import type { Settings } from './settings.ts';
import { YOUTUBE_DOMAINS, youtubeRulesFrom } from './youtube.ts';

export const SCRIPTLETS_DIR = 'scriptlets';
/**
 * Помощники есть для суффиксов до четырёх меток. В списке публичных суффиксов встречаются и
 * длиннее (до семи — служебные адреса облачных хостингов, 0,4% правил): сайтов с правилами entity
 * на них нет, а файлов понадобилось бы вдвое больше.
 */
export const MAX_SUFFIX_LABELS = 4;

/**
 * Скрипт-помощник бандла entity для хоста с публичным суффиксом из labels меток; null — такого
 * помощника нет (тогда бандл правила entity для хоста не применяет).
 */
export function suffixHelperFile(bundleFile: string, labels: number): string | null {
  return Number.isInteger(labels) && labels >= 1 && labels <= MAX_SUFFIX_LABELS
    ? `${bundleFile.replace(/\.js$/, '')}.psl${labels}.js`
    : null;
}
export const SCRIPTLETS_META_PATH = `${SCRIPTLETS_DIR}/meta.json`;
/** Префикс id зарегистрированных скриптов (id не должен начинаться с «_»). */
export const SCRIPTLET_SCRIPT_PREFIX = 'rvv-sl-';

export type ScriptletWorld = 'MAIN' | 'ISOLATED';

/** Все сайты: бандл общих правил («##+js(…)» без доменов). */
export const ALL_HOSTS = '*';

export interface ScriptletBundle {
  /** id регистрации: rvv-sl-<список>-<мир>-<номер>. */
  readonly id: string;
  readonly list: FilterListId;
  readonly world: ScriptletWorld;
  /** Путь в пакете. */
  readonly file: string;
  /** Хосты для шаблонов регистрации (с поддоменами); [ALL_HOSTS] — все сайты. */
  readonly hosts: readonly string[];
  /** Скриптлет бандла («set-constant»); у бандла общих правил его нет. */
  readonly scriptlet?: string;
}

/** Бандл правил с entity («site.*») и «host>>»: внедряется service worker. */
export interface ScriptletDynamicBundle {
  /** id регистрации для запомненных хостов: rvv-sl-<список>-<мир>-dyn-<скриптлет>. */
  readonly id: string;
  readonly list: FilterListId;
  readonly world: ScriptletWorld;
  readonly file: string;
  /** Ключи «site.*», «/выражение/», «host>>», «site.*>>», для которых в бандле есть вызовы. */
  readonly keys: readonly string[];
  /** Скриптлет бандла («set-constant»). */
  readonly scriptlet: string;
}

export interface ScriptletsMeta {
  readonly bundles: readonly ScriptletBundle[];
  readonly dynamic: readonly ScriptletDynamicBundle[];
  /**
   * Где скриптлеты не нужны вовсе: @@…$document из списков. На доменах YouTube бандлы работают
   * или нет в зависимости от настроек — см. youtubeRulesFrom.
   */
  readonly excludedHosts: readonly string[];
}

/** Ключ chrome.storage.local: запомненные хосты бандлов entity и «host>>» — [id бандла, хост]. */
export const LEARNED_HOSTS_KEY = 'scriptletHosts';

/** Шаблоны адресов для хостов (включая поддомены). Отсортированы, как их возвращает Chrome. */
export function hostPatterns(hosts: readonly string[]): string[] {
  if (hosts.includes(ALL_HOSTS)) return ['http://*/*', 'https://*/*'];
  const patterns = hosts.map((host) => (isIpAddress(host) ? `*://${host}/*` : `*://*.${host}/*`));
  return [...new Set(patterns)].sort();
}

/**
 * Регистрации бандлов для текущих настроек: только включённые списки, пока включены защита
 * и скриптлеты. Белый список, как и для скрипта YouTube, проверяется по адресу документа
 * (excludeMatches): фрейм другого сайта на странице из белого списка обрабатывается.
 * Бандлы entity и «host>>» регистрируются на запомненных хостах (learned) — отдельной
 * регистрацией на каждую длину публичного суффикса, вместе со скриптом-помощником.
 * На доменах YouTube бандл работает, только если реклама там убирается правилами из списков, а
 * его список — список uBO (youtubeRulesFrom); иначе эти домены у него исключены.
 *
 * В режиме «selected» шаблоны есть только для хостов включённых сайтов. Это и облегчает
 * расширение: каждый новый процесс вкладки или фрейма разбирает все шаблоны всех скриптов,
 * а без ограничения их десятки тысяч.
 */
export function scriptletRegistrations(
  meta: ScriptletsMeta,
  settings: Settings,
  learned: HostPairs,
  suffixes: SuffixList,
): chrome.scripting.RegisteredContentScript[] {
  if (!settings.enabled || !settings.scriptlets) return [];
  const selected = settings.mode === 'selected';
  if (selected && settings.sites.length === 0) return [];
  const sites = selected ? indexSites(settings.sites) : null;
  const exclusions = (hosts: readonly string[]) => ({ hosts, ...indexSites(hosts) });
  const base = selected ? meta.excludedHosts : [...settings.allowlist, ...meta.excludedHosts];
  const withYoutube = exclusions([...base, ...YOUTUBE_DOMAINS]);
  const withoutYoutube = settings.youtubeAds && settings.youtubeFromLists ? exclusions(base) : null;
  const scoped = (hosts: readonly string[]): readonly string[] => {
    if (!sites) return hosts;
    return hosts.includes(ALL_HOSTS) ? settings.sites : sites.restrict(hosts);
  };
  // Запомненные хосты бандла — по длине публичного суффикса: у каждой длины свой помощник.
  const learnedByBundle = new Map<string, Map<number, string[]>>();
  for (const [id, host] of learned) {
    const labels = entitySuffixLabels(host, suffixes);
    const byLabels = learnedByBundle.get(id) ?? new Map<number, string[]>();
    const group = byLabels.get(labels);
    if (group) group.push(host);
    else byLabels.set(labels, [host]);
    learnedByBundle.set(id, byLabels);
  }
  interface Target extends ScriptletBundle {
    readonly js: readonly string[];
  }
  const targets: Target[] = [
    ...meta.bundles.map((bundle) => ({ ...bundle, js: [bundle.file] })),
    ...meta.dynamic.flatMap(({ id, list, world, file }) =>
      [...(learnedByBundle.get(id) ?? [])].flatMap(([labels, hosts]) => {
        // «…-s2» — хосты с суффиксом из двух меток. Для суффикса длиннее MAX_SUFFIX_LABELS
        // помощника нет: бандл регистрируется без него и правила entity на таком хосте не
        // применяет, а правила с выражением и «host>>» — применяет, как при первом визите.
        const helper = suffixHelperFile(file, labels);
        const js = helper === null ? [file] : [helper, file];
        return [{ id: `${id}-s${labels}`, list, world, file, hosts, js }];
      }),
    ),
  ];
  const registrations: chrome.scripting.RegisteredContentScript[] = [];
  for (const bundle of targets) {
    if (!settings.rulesets[bundle.list]) continue;
    const excluded =
      withoutYoutube && youtubeRulesFrom(settings, bundle.list) ? withoutYoutube : withYoutube;
    // Покрытые исключением хосты отпадают целиком. Для остальных нужны только
    // исключения ниже по дереву доменов, например m.vk.com для vk.com.
    const hosts = scoped(bundle.hosts).filter(
      (host) => host === ALL_HOSTS || !excluded.covers(host),
    );
    if (!hosts.length) continue;
    const relevant = hosts.includes(ALL_HOSTS)
      ? excluded.hosts
      : hosts.flatMap(excluded.subdomains);
    registrations.push({
      id: bundle.id,
      js: [...bundle.js],
      matches: hostPatterns(hosts),
      excludeMatches: hostPatterns(relevant),
      runAt: 'document_start',
      allFrames: true,
      matchOriginAsFallback: true,
      world: bundle.world,
      persistAcrossSessions: true,
    });
  }
  return registrations;
}

/**
 * Чьим бандлам можно работать в документе с хостом own: функция «список → можно» или null, если
 * скриптлеты на этом хосте не нужны вовсе (@@…$document). На доменах YouTube — только спискам uBO
 * и только когда реклама там убирается правилами из списков.
 */
function allowedLists(
  meta: ScriptletsMeta,
  settings: Settings,
  own: string,
): ((list: FilterListId) => boolean) | null {
  const chain = new Set(hostnameChain(own));
  if (meta.excludedHosts.some((host) => chain.has(host))) return null;
  const youtube = YOUTUBE_DOMAINS.some((domain) => chain.has(domain));
  return (list) => !youtube || youtubeRulesFrom(settings, list);
}

/**
 * Бандлы entity и «host>>», которые нужно внедрить в документ с хостом own во вкладке с хостом
 * top: включённые списки, ключи подходят, сайт не в белом списке и не исключён. Entity — по
 * списку публичных суффиксов, выражение сверяется с хостом документа. Для фрейма известен только предок верхнего уровня; точный выбор по
 * всем предкам делает сам бандл. В режиме «selected» решает сайт вкладки: он должен быть включён.
 */
export function dynamicBundlesFor(
  meta: ScriptletsMeta,
  settings: Settings,
  own: string,
  top: string | null,
  suffixes: SuffixList,
): ScriptletDynamicBundle[] {
  if (!settings.enabled || !settings.scriptlets || own === '') return [];
  if (settings.mode === 'selected') {
    if (!isSiteProtected(settings, top ?? own)) return [];
  } else if (findAllowlistEntry(own, settings.allowlist)) {
    return [];
  }
  const allowed = allowedLists(meta, settings, own);
  if (!allowed) return [];
  const keys = new Set(hostKeys(own, suffixes));
  if (top && top !== own) for (const key of hostKeys(top, suffixes)) keys.add(`${key}>>`);
  const fits = (key: string): boolean =>
    isPatternKey(key) ? matchesPattern(key, own) : keys.has(key);
  return meta.dynamic.filter(
    (bundle) => settings.rulesets[bundle.list] && allowed(bundle.list) && bundle.keys.some(fits),
  );
}

/**
 * Режим «selected»: зарегистрированы ли бандлы на хосте own. Регистрация есть только для хостов
 * включённых сайтов; документ другого сайта во включённой вкладке (встроенный плеер) под неё
 * не попадает.
 */
export function isRegisteredHost(settings: Settings, own: string): boolean {
  return settings.mode === 'all' || findAllowlistEntry(own, settings.sites) !== null;
}

/**
 * Бандлы обычных правил (не entity) для документа с хостом own: общие и те, в чьих хостах есть
 * own или его родительский домен. Нужны в режиме «selected» для фрейма другого сайта во
 * включённой вкладке: зарегистрировать их там нельзя, поэтому их внедряет service worker.
 */
export function staticBundlesFor(
  meta: ScriptletsMeta,
  settings: Settings,
  own: string,
): ScriptletBundle[] {
  if (!settings.enabled || !settings.scriptlets || own === '') return [];
  const allowed = allowedLists(meta, settings, own);
  if (!allowed) return [];
  const chain = new Set(hostnameChain(own));
  return meta.bundles.filter(
    (bundle) =>
      settings.rulesets[bundle.list] &&
      allowed(bundle.list) &&
      (bundle.hosts.includes(ALL_HOSTS) || bundle.hosts.some((host) => chain.has(host))),
  );
}
