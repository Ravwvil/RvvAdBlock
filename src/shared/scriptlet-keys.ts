// Ключи поиска скриптлетов для документа — общие для бандла (src/scriptlets/runner.ts) и
// service worker, который по тем же ключам решает, внедрять ли бандлы entity и «host>>».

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
