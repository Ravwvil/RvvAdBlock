// Таблица всплывающих окон: фильтры $popup встроенных списков в виде, удобном service worker.
// Формат общий для сборки (src/converter/popup.ts) и service worker (src/background/popups.ts).
//
// popups/<список>.json — PopupList. DNR всплывающие окна не различает, поэтому эти фильтры
// сверяет сам service worker: с адресом вкладки, которую открыла страница.
import { siteOf } from './domain.ts';
import type { FilterListId } from './filter-lists.ts';
import { hostEntities, isExactEntityMatch } from './entity-rules.ts';
import { hostnameChain } from './scriptlet-keys.ts';

export const POPUPS_DIR = 'popups';

export function popupListPath(listId: FilterListId): string {
  return `${POPUPS_DIR}/${listId}.json`;
}

/** Один фильтр $popup. Все заданные условия должны выполняться. */
export interface PopupRule {
  /** Хост из шаблона «||host^»: адрес ведёт на этот хост или его поддомен. */
  readonly h?: string;
  /** Регулярное выражение адреса (исходник). Нет ни h, ни re — подходит любой адрес. */
  readonly re?: string;
  /** Регистр в re важен ($match-case). */
  readonly cs?: true;
  /** 1 — только адрес другого сайта ($third-party), -1 — только того же сайта. */
  readonly p?: 1 | -1;
  /** $domain=: где открыто окно — хосты и entity («site.*»). */
  readonly d?: readonly string[];
  /** $domain=~…: где фильтр не действует. */
  readonly nd?: readonly string[];
  /** $to=: куда ведёт адрес — хосты и entity. */
  readonly t?: readonly string[];
  /** $to=~… и $denyallow=: куда фильтр не действует. */
  readonly nt?: readonly string[];
}

export interface PopupList {
  /** Фильтры «||host^$popup» без условий: закрывается любая вкладка, открытая на такой хост. */
  readonly hosts: readonly string[];
  readonly rules: readonly PopupRule[];
  /** Исключения «@@…$popup»: действуют на фильтры всех списков. */
  readonly exceptions: readonly PopupRule[];
}

export interface PopupRequest {
  /** Адрес, который открывается во вкладке (http или https). */
  readonly url: string;
  /** Хост этого адреса. */
  readonly host: string;
  /** Хост документа, открывшего вкладку. */
  readonly sourceHost: string;
}

/**
 * Адрес вкладки задаёт страница, а выражений около тысячи, многие с несколькими «.*»: на адресе
 * в сотни килобайт перебор занял бы service worker надолго. Для более длинного адреса
 * проверяются только хосты, без регулярных выражений. Настоящие рекламные адреса короче.
 */
export const MAX_POPUP_URL_LENGTH = 8192;

interface PreparedRule {
  readonly rule: PopupRule;
  /** Компилируется при первом обращении; null — исходник не компилируется. */
  regex?: RegExp | null;
}

export interface PreparedPopupList {
  readonly hosts: ReadonlySet<string>;
  readonly rules: readonly PreparedRule[];
  readonly exceptions: readonly PreparedRule[];
}

export function preparePopupList(list: PopupList): PreparedPopupList {
  return {
    hosts: new Set(list.hosts),
    rules: list.rules.map((rule) => ({ rule })),
    exceptions: list.exceptions.map((rule) => ({ rule })),
  };
}

interface MatchContext {
  /** null — адрес слишком длинный, регулярные выражения по нему не запускаются. */
  readonly url: string | null;
  /** Хост адреса и его родительские домены. */
  readonly chain: readonly string[];
  /** Ключи хоста адреса — для $to=. */
  readonly target: HostKeys;
  /** Ключи хоста источника — для $domain=. */
  readonly source: HostKeys;
  readonly thirdParty: boolean;
}

/**
 * Хост, его родительские домены и entity («site.*»), под которые он подходит. exact — только
 * точные совпадения с entity, wide — любые (см. isExactEntityMatch): условие, из-за которого
 * вкладка закроется, сверяется по exact, а условие, которое её спасает, — по wide.
 */
interface HostKeys {
  readonly exact: ReadonlySet<string>;
  readonly wide: ReadonlySet<string>;
}

function hostKeys(host: string): HostKeys {
  const chain = hostnameChain(host);
  const pairs = hostEntities(host);
  return {
    exact: new Set([
      ...chain,
      ...pairs.filter(([e, d]) => isExactEntityMatch(e, d)).map(([entity]) => entity),
    ]),
    wide: new Set([...chain, ...pairs.map(([entity]) => entity)]),
  };
}

const intersects = (items: readonly string[], keys: ReadonlySet<string>): boolean =>
  items.some((item) => keys.has(item));

function regexOf(prepared: PreparedRule): RegExp | null {
  if (prepared.regex === undefined) {
    try {
      prepared.regex = new RegExp(prepared.rule.re ?? '', prepared.rule.cs ? '' : 'i');
    } catch {
      // Сборка проверяет исходники; файл из другой версии не должен ломать service worker.
      prepared.regex = null;
    }
  }
  return prepared.regex;
}

/** blocking — фильтр закрывает вкладку; иначе это исключение, которое её оставляет. */
function ruleMatches(prepared: PreparedRule, ctx: MatchContext, blocking: boolean): boolean {
  const { rule } = prepared;
  // Домены «где действует» у блокирующего фильтра — точно, «где не действует» — широко; у
  // исключения — наоборот: неточность entity всегда в сторону «не закрывать».
  const applies = blocking ? 'exact' : 'wide';
  const excluded = blocking ? 'wide' : 'exact';
  if (rule.h !== undefined && !ctx.chain.includes(rule.h)) return false;
  if (rule.p === 1 && !ctx.thirdParty) return false;
  if (rule.p === -1 && ctx.thirdParty) return false;
  if (rule.d && !intersects(rule.d, ctx.source[applies])) return false;
  if (rule.nd && intersects(rule.nd, ctx.source[excluded])) return false;
  if (rule.t && !intersects(rule.t, ctx.target[applies])) return false;
  if (rule.nt && intersects(rule.nt, ctx.target[excluded])) return false;
  if (rule.re === undefined) return true;
  return ctx.url !== null && (regexOf(prepared)?.test(ctx.url) ?? false);
}

/**
 * Подходит ли адрес под фильтры $popup: есть блокирующий фильтр и нет исключения. Исключение из
 * любого списка отменяет фильтр любого списка — как в uBO, где списки объединены.
 */
export function matchPopup(lists: readonly PreparedPopupList[], request: PopupRequest): boolean {
  const ctx: MatchContext = {
    url: request.url.length > MAX_POPUP_URL_LENGTH ? null : request.url,
    chain: hostnameChain(request.host),
    target: hostKeys(request.host),
    source: hostKeys(request.sourceHost),
    thirdParty: siteOf(request.host) !== siteOf(request.sourceHost),
  };
  const blocked = lists.some(
    (list) =>
      ctx.chain.some((host) => list.hosts.has(host)) ||
      list.rules.some((rule) => ruleMatches(rule, ctx, true)),
  );
  if (!blocked) return false;
  return !lists.some((list) => list.exceptions.some((rule) => ruleMatches(rule, ctx, false)));
}
