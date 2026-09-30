// Запуск скриптлетов uBlock Origin в документе. Бандл собирается при сборке
// (scripts/lib/scriptlet-bundles.ts): код нужных скриптлетов uBO как есть + таблица вызовов.
// Здесь только выбор вызовов для текущего документа — по его хосту и родительским доменам,
// entity («site.*»), страницам-предкам («host>>») и исключениям #@#+js. Работает в мире
// страницы (MAIN) или в изолированном мире расширения — как требует скриптлет.

import { lookupKeys } from '../shared/scriptlet-keys.ts';

export { entityKeys, hostnameChain, lookupKeys } from '../shared/scriptlet-keys.ts';

export type ScriptletFunction = (...args: string[]) => unknown;

/** Таблица вызовов бандла. Номер вызова n в refs; ~n — исключение этого вызова. */
export interface ScriptletTable {
  /** Уникальные строки аргументов. */
  readonly args: readonly string[];
  /** Вызовы: [номер функции, ...номера аргументов]. */
  readonly calls: readonly (readonly number[])[];
  /** Ключ (хост, «site.*», «host>>», «site.*>>») → вызовы и исключения. */
  readonly hosts: readonly (readonly [string, readonly number[]])[];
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

/** Номера вызовов для документа с хостом own внутри страниц ancestors. */
export function selectCalls(
  table: ScriptletTable,
  own: string,
  ancestors: readonly string[] = [],
): number[] {
  if (own === '') return [];
  const keys = lookupKeys(own, ancestors);
  if (keys.some((key) => table.off.includes(key))) return [];

  const hosts = new Map(table.hosts);
  const refs = new Set<number>(table.generic);
  for (const key of keys) {
    for (const ref of hosts.get(key) ?? []) refs.add(ref);
  }

  const selected: number[] = [];
  for (const ref of refs) {
    if (ref >= 0 && !refs.has(~ref)) selected.push(ref);
  }
  return selected.sort((a, b) => a - b);
}

/** Точка входа бандла. Ошибка одного скриптлета не мешает остальным. */
export function runScriptlets(
  functions: readonly ScriptletFunction[],
  table: ScriptletTable,
): void {
  let hosts: { own: string; ancestors: string[] };
  try {
    hosts = documentHosts(document.location);
  } catch {
    return;
  }
  for (const ref of selectCalls(table, hosts.own, hosts.ancestors)) {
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
