// Запуск скриптлетов uBlock Origin в документе. Бандл собирается при сборке
// (scripts/lib/scriptlet-bundles.ts): код нужных скриптлетов uBO как есть + таблица вызовов.
// Здесь только выбор вызовов для текущего документа — по его хосту и родительским доменам,
// entity («site.*»), выражениям («/…/»), страницам-предкам («host>>») и исключениям #@#+js. Работает в мире
// страницы (MAIN) или в изолированном мире расширения — как требует скриптлет.
//
// Entity — это сайт на любом публичном суффиксе, а списка суффиксов у бандла нет: длину суффикса
// хоста ему сообщает скрипт-помощник, который service worker ставит перед бандлом (см.
// SUFFIX_LABELS_KEY в src/shared/scriptlet-keys.ts).

import {
  isPatternKey,
  lookupKeys,
  matchesPattern,
  SUFFIX_LABELS_KEY,
} from '../shared/scriptlet-keys.ts';

export {
  exactEntityKeys,
  hostnameChain,
  lookupKeys,
  wideEntityKeys,
} from '../shared/scriptlet-keys.ts';

export type ScriptletFunction = (...args: string[]) => unknown;

/** Таблица вызовов бандла. Номер вызова n в refs; ~n — исключение этого вызова. */
export interface ScriptletTable {
  /** Уникальные строки аргументов. */
  readonly args: readonly string[];
  /** Вызовы: [номер функции, ...номера аргументов]. */
  readonly calls: readonly (readonly number[])[];
  /** Ключ (хост, «site.*», «host>>», «site.*>>») → вызовы и исключения. */
  readonly hosts: readonly (readonly [string, readonly number[]])[];
  /** То же для ключей-выражений («/…/»): с каждым сверяется хост документа. */
  readonly patterns?: readonly (readonly [string, readonly number[]])[];
  /** Вызовы для всех сайтов. */
  readonly generic: readonly number[];
  /** Ключи (как в hosts), где все скриптлеты отключены (#@#+js()). */
  readonly off: readonly string[];
}

function hostFromOrigin(origin: string): string {
  const scheme = origin.indexOf('://');
  if (scheme < 0) return '';
  const rest = origin.slice(scheme + 3);
  const port = rest.lastIndexOf(':');
  // IPv6 в квадратных скобках скриптлеты не интересуют.
  return (port > 0 && !rest.startsWith('[') ? rest.slice(0, port) : rest).toLowerCase();
}

/**
 * Хост документа и хосты его предков. Для about:blank и srcdoc берётся origin (он наследуется
 * от родителя), как это делает uBO Lite.
 */
export function documentHosts(
  location: Pick<Location, 'origin'> & {
    readonly ancestorOrigins?: { readonly length: number; readonly [index: number]: string };
  },
): { own: string; ancestors: string[] } {
  const own = hostFromOrigin(location.origin);
  const ancestors: string[] = [];
  const list = location.ancestorOrigins;
  if (list) {
    for (let i = 0; i < list.length; i++) {
      const host = hostFromOrigin(list[i] ?? '');
      if (host !== '') ancestors.push(host);
    }
  }
  return { own, ancestors };
}

/**
 * Номера вызовов для документа с хостом own внутри страниц ancestors. suffixLabels — длина
 * публичного суффикса own; без неё правила entity самого хоста не применяются, но исключения
 * («site.*#@#+js(…)») действуют — по неточному совпадению с entity.
 */
export function selectCalls(
  table: ScriptletTable,
  own: string,
  ancestors: readonly string[] = [],
  suffixLabels?: number,
): number[] {
  if (own === '') return [];
  const keys = lookupKeys(own, ancestors, suffixLabels);
  if ([...keys.apply, ...keys.exceptOnly].some((key) => table.off.includes(key))) return [];
  if (table.off.some((key) => isPatternKey(key) && matchesPattern(key, own))) return [];

  const hosts = new Map(table.hosts);
  const refs = new Set<number>(table.generic);
  for (const key of keys.apply) {
    for (const ref of hosts.get(key) ?? []) refs.add(ref);
  }
  for (const [key, list] of table.patterns ?? []) {
    if (matchesPattern(key, own)) for (const ref of list) refs.add(ref);
  }
  // Отрицательный номер (~n) — исключение вызова n.
  for (const key of keys.exceptOnly) {
    for (const ref of hosts.get(key) ?? []) if (ref < 0) refs.add(ref);
  }

  const selected: number[] = [];
  for (const ref of refs) {
    if (ref >= 0 && !refs.has(~ref)) selected.push(ref);
  }
  return selected.sort((a, b) => a - b);
}

/**
 * Забирает длину публичного суффикса, оставленную скриптом-помощником, и удаляет её: в мире
 * страницы свойство не должно оставаться. undefined — помощника перед бандлом не было.
 */
export function takeSuffixLabels(holder: Record<string, unknown>): number | undefined {
  const value = holder[SUFFIX_LABELS_KEY];
  try {
    delete holder[SUFFIX_LABELS_KEY];
  } catch {
    // Свойство могла переопределить страница — тогда оно не наше, и удалять его не нам.
  }
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Точка входа бандла. Ошибка одного скриптлета не мешает остальным. */
export function runScriptlets(
  functions: readonly ScriptletFunction[],
  table: ScriptletTable,
): void {
  const suffixLabels = takeSuffixLabels(globalThis);
  let hosts: { own: string; ancestors: string[] };
  try {
    hosts = documentHosts(document.location);
  } catch {
    return;
  }
  for (const ref of selectCalls(table, hosts.own, hosts.ancestors, suffixLabels)) {
    const call = table.calls[ref];
    const fn = call ? functions[call[0] ?? -1] : undefined;
    if (!call || !fn) continue;
    try {
      fn(...call.slice(1).map((index) => table.args[index] ?? ''));
    } catch {
      // Скриптлет упал на этой странице — остальные всё равно выполняются.
    }
  }
}
