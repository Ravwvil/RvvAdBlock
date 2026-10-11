// Бандлы скриптлетов (scriptlets/meta.json в пакете) и их регистрация как content scripts.
// Бандл — код скриптлетов uBO и таблица вызовов для части хостов одного списка в одном мире
// (MAIN — мир страницы, ISOLATED — изолированный мир расширения). Chrome внедряет его на
// document_start, до скриптов страницы, только на хостах бандла.
//
// Правила с entity («site.*»), выражением вместо домена («/…/») и «host>>» в шаблоны регистрации
// не выражаются. Их бандлы (dynamic)
// service worker внедряет по запросу content script, когда хост документа подходит, и
// запоминает хост: со следующего визита бандл зарегистрирован и на нём (LearnedHosts).
//
// Подходит ли хост под entity, service worker решает по списку публичных суффиксов. Вызовы на
// странице выбирает сам бандл, а списка у него нет, поэтому перед бандлом выполняется его
// скрипт-помощник «<бандл>.pslN.js»: он сообщает длину публичного суффикса хоста (N меток).
// Помощники у каждого бандла свои: один и тот же файл content script Chrome выполняет во фрейме
// только один раз, даже если он указан в нескольких регистрациях (и в разных мирах).
import { findAllowlistEntry, isSiteProtected, restrictToSites } from './site-scope.ts';
import { isIPv4 } from './domain.ts';
import type { FilterListId } from './filter-lists.ts';
import { entitySuffixLabels, hostKeys, type SuffixList } from './psl.ts';
import { hostnameChain, isPatternKey, matchesPattern } from './scriptlet-keys.ts';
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

/** Запомненные хосты бандлов entity и «host>>»: [id бандла, хост], от старых к новым. */
export type LearnedHosts = readonly (readonly [string, string])[];

/** Ключ chrome.storage.local для LearnedHosts. */
export const LEARNED_HOSTS_KEY = 'scriptletHosts';
/** Больше не храним: самые старые записи вытесняются. */
export const MAX_LEARNED_HOSTS = 500;

/** Добавляет хост к бандлам; при переполнении вытесняет самые старые записи. */
export function addLearnedHosts(
  learned: LearnedHosts,
  bundleIds: readonly string[],
  host: string,
): LearnedHosts {
  const fresh = bundleIds.filter((id) => !learned.some(([b, h]) => b === id && h === host));
  if (fresh.length === 0) return learned;
  const next = [...learned, ...fresh.map((id) => [id, host] as const)];
  return next.slice(Math.max(0, next.length - MAX_LEARNED_HOSTS));
}

/** Проверка данных из хранилища: повреждённые записи отбрасываются. */
export function normalizeLearnedHosts(raw: unknown): LearnedHosts {
  if (!Array.isArray(raw)) return [];
  return (raw as unknown[])
    .filter(
      (entry): entry is [string, string] =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        typeof entry[1] === 'string',
    )
    .slice(-MAX_LEARNED_HOSTS);
}

/** Шаблоны адресов для хостов (включая поддомены). Отсортированы, как их возвращает Chrome. */
export function hostPatterns(hosts: readonly string[]): string[] {
  if (hosts.includes(ALL_HOSTS)) return ['http://*/*', 'https://*/*'];
  const patterns = hosts.map((host) => (isIPv4(host) ? `*://${host}/*` : `*://*.${host}/*`));
  return [...new Set(patterns)].sort();
}

/** Хост и его родительские домены. */
function withParents(host: string): string[] {
  const out: string[] = [];
  for (let rest = host; rest !== '';) {
    out.push(rest);
    const dot = rest.indexOf('.');
    rest = dot < 0 ? '' : rest.slice(dot + 1);
  }
  return out;
}

/**
 * Какие исключения относятся к хостам бандла: исключение для самого хоста бандла, его
 * поддомена или родительского домена. Остальные в excludeMatches бандла не нужны.
 */
function relevantExclusions(hosts: readonly string[], excluded: readonly string[]): string[] {
  const hostSet = new Set(hosts);
  const excludedSet = new Set(excluded);
  const out = new Set<string>();
  for (const entry of excluded) {
    if (withParents(entry).some((parent) => hostSet.has(parent))) out.add(entry);
  }
  for (const host of hosts) {
    for (const parent of withParents(host)) if (excludedSet.has(parent)) out.add(parent);
  }
  return [...out];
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
  learned: LearnedHosts,
  suffixes: SuffixList,
): chrome.scripting.RegisteredContentScript[] {
  if (!settings.enabled || !settings.scriptlets) return [];
  const selected = settings.mode === 'selected';
  if (selected && settings.sites.length === 0) return [];
  const excluded = selected
    ? [...meta.excludedHosts]
    : [...new Set([...settings.allowlist, ...meta.excludedHosts])];
  const excludedWithYoutube = [...new Set([...excluded, ...YOUTUBE_DOMAINS])];
  const excludedFor = (list: FilterListId): readonly string[] =>
    youtubeRulesFrom(settings, list) ? excluded : excludedWithYoutube;
  const scoped = (hosts: readonly string[]): readonly string[] => {
    if (!selected) return hosts;
    return hosts.includes(ALL_HOSTS) ? settings.sites : restrictToSites(hosts, settings.sites);
  };
  // Запомненные хосты бандла — по длине публичного суффикса: у каждой длины свой помощник.
  const learnedByBundle = new Map<string, Map<number, string[]>>();
  for (const [id, host] of learned) {
    const labels = entitySuffixLabels(host, suffixes);
    const byLabels = learnedByBundle.get(id) ?? new Map<number, string[]>();
    byLabels.set(labels, [...(byLabels.get(labels) ?? []), host]);
    learnedByBundle.set(id, byLabels);
  }
  interface Target extends ScriptletBundle {
    readonly js: readonly string[];
  }
  const targets: Target[] = [
    ...meta.bundles.map((bundle) => ({ ...bundle, js: [bundle.file] })),
    ...meta.dynamic.flatMap(({ id, list, world, file }) =>
      [...(learnedByBundle.get(id) ?? [])].flatMap(([labels, hosts]) => {
        const helper = suffixHelperFile(file, labels);
        // «…-s2» — хосты с суффиксом из двух меток.
        return helper === null
          ? []
          : [{ id: `${id}-s${labels}`, list, world, file, hosts, js: [helper, file] }];
      }),
    ),
  ];
  return targets
    .filter((bundle) => settings.rulesets[bundle.list])
    .map((bundle) => {
      // Хост бандла, исключённый целиком, шаблона не получает: он всё равно не совпал бы.
      const excludedSet = new Set(excludedFor(bundle.list));
      const hosts = scoped(bundle.hosts).filter(
        (host) => host === ALL_HOSTS || !withParents(host).some((p) => excludedSet.has(p)),
      );
      return { ...bundle, hosts };
    })
    .filter((bundle) => bundle.hosts.length > 0)
    .map((bundle) => {
      const relevant = bundle.hosts.includes(ALL_HOSTS)
        ? excludedFor(bundle.list)
        : relevantExclusions(bundle.hosts, excludedFor(bundle.list));
      return {
        id: bundle.id,
        js: [...bundle.js],
        matches: hostPatterns(bundle.hosts),
        excludeMatches: hostPatterns(relevant),
        runAt: 'document_start',
        allFrames: true,
        matchOriginAsFallback: true,
        world: bundle.world,
        persistAcrossSessions: true,
      };
    });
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
