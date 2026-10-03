// Фильтры $popup: declarativeNetRequest всплывающие окна не различает, поэтому из них получаются
// не правила DNR, а записи таблицы (src/shared/popups.ts), с которой service worker сверяет адрес
// вкладки, открытой страницей.
import { isValidHostname } from '../shared/domain.ts';
import type { PopupList, PopupRule } from '../shared/popups.ts';
import { hostnameChain } from '../shared/scriptlet-keys.ts';
import type { DomainType } from './dnr-types.ts';
import { skip, type Skip } from './reasons.ts';

/** Список доменов модификатора как в фильтре: обычные домены и entity («site.*»). */
export interface DomainList {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export interface PopupFilter {
  readonly exception: boolean;
  readonly rule: PopupRule;
}

export interface PopupFilterInput {
  readonly exception: boolean;
  /** Шаблон адреса в синтаксисе urlFilter (IDN уже в punycode); null — шаблона нет. */
  readonly urlFilter: string | null;
  /** Тело «/regex/»; null — шаблон обычный. */
  readonly regex: string | null;
  readonly matchCase: boolean;
  readonly domainType: DomainType | null;
  /** $domain= / $from=. */
  readonly from: DomainList;
  /** $to= и $denyallow=. */
  readonly to: DomainList;
}

/**
 * Регулярные выражения здесь выполняет JavaScript в service worker, а не RE2: ограничений DNR
 * нет (lookahead допустим), остаётся только разумный предел длины.
 */
export const MAX_POPUP_REGEX_LENGTH = 1000;

const PLAIN_HOST_RE = /^\|\|([a-z0-9._-]+)\^$/i;
/** «|javascript:…», «|data:…», «about:blank»: такие адреса во вкладке расширению не видны. */
const OTHER_SCHEME_RE = /^\|?(?:about|blob|data|dddata|javascript):/i;
/** Начало адреса с любой схемой и, возможно, поддоменами — якорь «||». */
const HOST_ANCHOR = '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^/?#]*\\.)?';
/** «^» — разделитель: всё, кроме букв, цифр и «_ - . %», либо конец адреса. */
const SEPARATOR = '(?:[^\\w.%-]|$)';

/**
 * Шаблон адреса (||, |, ^, *) → исходник регулярного выражения с той же семантикой, что у
 * urlFilter в declarativeNetRequest.
 */
export function urlFilterToRegex(urlFilter: string): string {
  let body = urlFilter;
  let prefix = '';
  let suffix = '';
  if (body.startsWith('||')) {
    prefix = HOST_ANCHOR;
    body = body.slice(2);
  } else if (body.startsWith('|')) {
    prefix = '^';
    body = body.slice(1);
  }
  if (body.endsWith('|')) {
    suffix = '$';
    body = body.slice(0, -1);
  }
  // Звёздочка на краю ничего не меняет: без якоря шаблон и так ищется в любом месте адреса.
  if (prefix === '') body = body.replace(/^\*+/, '');
  if (suffix === '') body = body.replace(/\*+$/, '');
  let out = '';
  for (const char of body) {
    if (char === '*') out += '.*';
    else if (char === '^') out += SEPARATOR;
    else out += char.replace(/[.+?$(){}[\]|\\/]/, '\\$&');
  }
  return prefix + out + suffix;
}

function nonEmpty<K extends string>(
  key: K,
  values: readonly string[],
): Partial<Record<K, string[]>> {
  return values.length > 0 ? ({ [key]: [...values] } as Record<K, string[]>) : {};
}

/** Запись таблицы всплывающих окон из разобранного фильтра или причина пропуска. */
export function popupFilter(input: PopupFilterInput): PopupFilter | Skip {
  let pattern: Pick<PopupRule, 'h' | 're' | 'cs'> = {};
  if (input.regex !== null) {
    if (input.regex.length > MAX_POPUP_REGEX_LENGTH) return skip('regex-too-long');
    try {
      new RegExp(input.regex);
    } catch {
      return skip('regex-invalid');
    }
    pattern = { re: input.regex };
  } else if (input.urlFilter !== null) {
    if (OTHER_SCHEME_RE.test(input.urlFilter)) return skip('popup-scheme');
    const host = PLAIN_HOST_RE.exec(input.urlFilter)?.[1]?.toLowerCase();
    pattern =
      host !== undefined && isValidHostname(host, { allowSingleLabel: true })
        ? { h: host }
        : { re: urlFilterToRegex(input.urlFilter) };
  } else if (input.from.include.length === 0 && input.to.include.length === 0) {
    // Без шаблона и без доменов фильтр закрывал бы любую вкладку, открытую любой страницей.
    return skip('too-broad');
  }
  if (pattern.re !== undefined && input.matchCase) pattern = { ...pattern, cs: true };

  const rule: PopupRule = {
    ...pattern,
    ...(input.domainType
      ? { p: input.domainType === 'thirdParty' ? (1 as const) : (-1 as const) }
      : {}),
    ...nonEmpty('d', input.from.include),
    ...nonEmpty('nd', input.from.exclude),
    ...nonEmpty('t', input.to.include),
    ...nonEmpty('nt', input.to.exclude),
  };
  return { exception: input.exception, rule };
}

export interface PopupListStats {
  readonly hosts: number;
  readonly rules: number;
  readonly exceptions: number;
}

/** Фильтр «||host^$popup» без условий. */
const isPlainHost = (rule: PopupRule): rule is PopupRule & { h: string } =>
  rule.h !== undefined && Object.keys(rule).length === 1;

/** Таблица всплывающих окон одного списка: без повторов и без записей, покрытых набором хостов. */
export function buildPopupList(filters: readonly PopupFilter[]): PopupList {
  const blocking = filters.filter((f) => !f.exception).map((f) => f.rule);
  const all = new Set(blocking.filter(isPlainHost).map((rule) => rule.h));
  // Хост, у которого в наборе есть родительский домен, лишний: набор покрывает поддомены.
  const covered = (host: string, self: boolean): boolean =>
    hostnameChain(host).some((parent, index) => (self || index > 0) && all.has(parent));
  const hosts = [...all].filter((host) => !covered(host, false)).sort();

  const unique = (rules: readonly PopupRule[]): PopupRule[] => {
    const seen = new Set<string>();
    return rules.filter((rule) => {
      const key = JSON.stringify(rule);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const rules = unique(
    blocking.filter(
      (rule) => !isPlainHost(rule) && !(rule.h !== undefined && covered(rule.h, true)),
    ),
  );
  const exceptions = unique(filters.filter((f) => f.exception).map((f) => f.rule));
  return { hosts, rules, exceptions };
}
