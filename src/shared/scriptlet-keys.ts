// Ключи поиска скриптлетов для документа — общие для бандла (src/scriptlets/runner.ts) и
// service worker, который по тем же ключам решает, внедрять ли бандлы entity и «host>>».
// Модуль без зависимостей: он входит в каждый бандл.

/**
 * Ключ-выражение «/…/»: в правиле вместо домена стоит регулярное выражение для хоста документа
 * (uBO «/^www\.site\d+\.xyz$/##…», AdGuard «[$domain=/site\d+/]##…»). Хост с «/» не начинается.
 */
export function isPatternKey(key: string): boolean {
  return key.startsWith('/');
}

/** Подходит ли хост под ключ-выражение. Некорректные выражения отсеивает сборка. */
export function matchesPattern(key: string, host: string): boolean {
  try {
    return new RegExp(key.slice(1, -1)).test(host);
  } catch {
    return false;
  }
}

/** Хост и его родительские домены: «a.b.c» → «a.b.c», «b.c», «c». */
export function hostnameChain(hostname: string): string[] {
  const chain: string[] = [];
  let rest = hostname;
  for (;;) {
    if (rest !== '') chain.push(rest);
    const dot = rest.indexOf('.');
    if (dot < 0) break;
    rest = rest.slice(dot + 1);
  }
  return chain;
}

/**
 * Свойство глобального объекта, через которое service worker сообщает бандлу, сколько меток
 * хоста занимает публичный суффикс. Список публичных суффиксов есть только у service worker
 * (src/shared/psl.ts), а выбирает вызовы сам бандл — на странице. Поэтому перед бандлом с
 * правилами entity выполняется его крошечный скрипт-помощник «<бандл>.pslN.js», который кладёт
 * сюда число N; бандл читает его и сразу удаляет.
 */
export const SUFFIX_LABELS_KEY = '__rvvSuffixLabels';

/**
 * Entity хоста при известной длине публичного суффикса: для самого хоста и его родительских
 * доменов до «сайта». «www.site.co.uk» при суффиксе из двух меток → «www.site.*», «site.*».
 */
export function exactEntityKeys(host: string, suffixLabels: number): string[] {
  const labels = host.split('.');
  const keys: string[] = [];
  for (let start = 0; start < labels.length - suffixLabels; start++) {
    keys.push(`${labels.slice(start, labels.length - suffixLabels).join('.')}.*`);
  }
  return keys;
}

/**
 * «Широкие» entity-ключи цепочки хоста — без списка публичных суффиксов: у «www.site.co.uk» это
 * «www.site.co.*», «www.site.*», «site.co.*», «site.*» и т. д. Нужны бандлу только для
 * страниц-предков («site.*>>»): длины их суффиксов он не знает. Нужно ли внедрять бандл вообще,
 * точно решает service worker.
 */
export function wideEntityKeys(chain: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const host of chain) {
    for (let end = host.lastIndexOf('.'); end > 0; end = host.lastIndexOf('.', end - 1)) {
      keys.add(`${host.slice(0, end)}.*`);
    }
  }
  return [...keys];
}

export interface LookupKeys {
  /** Ключи, по которым вызовы применяются. */
  readonly apply: string[];
  /**
   * Ключи только для исключений («site.*#@#+js(…)», «~site.*») — когда длина суффикса хоста
   * неизвестна. Обычные бандлы работают без помощника, а исключения с entity в них есть: по
   * неточному совпадению вызов отменяется (лишняя отмена безопаснее лишнего вызова).
   */
  readonly exceptOnly: string[];
}

/**
 * Ключи таблицы бандла для документа с хостом own внутри страниц ancestors — как в uBO
 * (scriptlet-filtering-core.js, retrieve): хост с родительскими доменами и entity, а для каждого
 * предка — «host>>» (правило для фреймов, встроенных в страницы этого хоста).
 * suffixLabels — длина публичного суффикса own; если она неизвестна, вызовы по entity самого
 * хоста не применяются, а исключения сверяются по «широким» entity.
 */
export function lookupKeys(
  own: string,
  ancestors: readonly string[] = [],
  suffixLabels?: number,
): LookupKeys {
  const chain = hostnameChain(own);
  const apply = [...chain];
  if (suffixLabels !== undefined) apply.push(...exactEntityKeys(own, suffixLabels));
  for (const ancestor of new Set(ancestors)) {
    const ancestorChain = hostnameChain(ancestor);
    for (const key of [...ancestorChain, ...wideEntityKeys(ancestorChain)]) {
      apply.push(`${key}>>`);
    }
  }
  return { apply, exceptOnly: suffixLabels === undefined ? wideEntityKeys(chain) : [] };
}
