// Бандлы скриптлетов (scriptlets/meta.json в пакете) и их регистрация как content scripts.
// Бандл — код скриптлетов uBO и таблица вызовов для части хостов одного списка в одном мире
// (MAIN — мир страницы, ISOLATED — изолированный мир расширения). Chrome внедряет его на
// document_start, до скриптов страницы, только на хостах бандла.
import { isIPv4 } from './domain.ts';
import type { FilterListId } from './filter-lists.ts';
import type { Settings } from './settings.ts';

export const SCRIPTLETS_DIR = 'scriptlets';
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
}

export interface ScriptletsMeta {
  readonly bundles: readonly ScriptletBundle[];
  /** Где скриптлеты не нужны вовсе: @@…$document из списков, домены собственного скрипта. */
  readonly excludedHosts: readonly string[];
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
 */
export function scriptletRegistrations(
  meta: ScriptletsMeta,
  settings: Settings,
): chrome.scripting.RegisteredContentScript[] {
  if (!settings.enabled || !settings.scriptlets) return [];
  const excluded = [...new Set([...settings.allowlist, ...meta.excludedHosts])];
  return meta.bundles
    .filter((bundle) => settings.rulesets[bundle.list])
    .map((bundle) => {
      const relevant = bundle.hosts.includes(ALL_HOSTS)
        ? excluded
        : relevantExclusions(bundle.hosts, excluded);
      return {
        id: bundle.id,
        js: [bundle.file],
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
