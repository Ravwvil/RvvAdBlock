// Запуск скриптлетов uBlock Origin в документе. Бандл собирается при сборке
// (scripts/lib/scriptlet-bundles.ts): код нужных скриптлетов uBO как есть + таблица вызовов.
// Здесь только выбор вызовов для текущего документа — по его хосту и родительским доменам,
// entity («site.*»), страницам-предкам («host>>») и исключениям #@#+js. Работает в мире
// страницы (MAIN) или в изолированном мире расширения — как требует скриптлет.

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
 * Ключи entity для цепочки хоста: у «www.site.co.uk» это «www.site.co.*», «www.site.*»,
 * «site.co.*», «site.*» и т. д. Как в uBO Lite: без списка публичных суффиксов — лишнее
 * совпадение возможно только с доменом, у которого та же «имя.*» часть.
 */
export function entityKeys(chain: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const host of chain) {
    for (let end = host.lastIndexOf('.'); end > 0; end = host.lastIndexOf('.', end - 1)) {
      keys.add(`${host.slice(0, end)}.*`);
    }
  }
  return [...keys];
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
 * Ключи таблицы для документа с хостом own внутри страниц ancestors — как в uBO
 * (scriptlet-filtering-core.js, retrieve): хост с родительскими доменами и entity, а для
 * каждого предка — «host>>» (правило для фреймов, встроенных в страницы этого хоста).
 */
export function lookupKeys(own: string, ancestors: readonly string[] = []): string[] {
  const chain = hostnameChain(own);
  const keys = [...chain, ...entityKeys(chain)];
  for (const ancestor of new Set(ancestors)) {
    const ancestorChain = hostnameChain(ancestor);
    for (const key of [...ancestorChain, ...entityKeys(ancestorChain)]) keys.push(`${key}>>`);
  }
  return keys;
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
