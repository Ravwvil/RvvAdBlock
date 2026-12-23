// Где работает защита: общий ответ для service worker, content script и popup.
// Модуль намеренно не зависит от настроек и списков фильтров: его подключает content script,
// который выполняется в каждом фрейме каждого сайта и должен оставаться маленьким.
import { hostnameChain } from './domain.ts';

/**
 * «selected» — только на сайтах из списка sites (по умолчанию), «all» — везде, кроме белого списка.
 */
export type SiteMode = 'selected' | 'all';

/** Часть настроек, от которой зависит, работает ли защита на сайте. */
export interface SiteScope {
  readonly enabled: boolean;
  readonly mode: SiteMode;
  readonly sites: readonly string[];
  readonly allowlist: readonly string[];
}

/** Самая специфичная запись списка сайтов, которая покрывает host (сам домен или родительский). */
export function findAllowlistEntry(host: string, allowlist: readonly string[]): string | null {
  if (allowlist.length === 0) return null;
  // Для одного хоста во фрейме достаточно нескольких поисков без копии всего списка.
  for (const candidate of hostnameChain(host.toLowerCase())) {
    if (allowlist.includes(candidate)) return candidate;
  }
  return null;
}

/** Один индекс на всю сверку регистраций. Список сайтов может содержать тысячи записей. */
export function indexSites(sites: readonly string[]) {
  const entries = new Set(sites);
  const children = new Map<string, string[]>();
  for (const site of entries) {
    for (const parent of hostnameChain(site).slice(1)) {
      const group = children.get(parent);
      if (group) group.push(site);
      else children.set(parent, [site]);
    }
  }
  const covers = (host: string): boolean => {
    for (let rest = host; rest !== '';) {
      if (entries.has(rest)) return true;
      const dot = rest.indexOf('.');
      if (dot === -1) return false;
      rest = rest.slice(dot + 1);
    }
    return false;
  };
  const subdomains = (host: string): readonly string[] => children.get(host) ?? [];
  // Берём более узкий домен каждой пары. Например, для правила yandex.ru и включённого
  // music.yandex.ru шаблон ограничиваем music.yandex.ru.
  const restrict = (hosts: readonly string[]): string[] => {
    const out = new Set<string>();
    for (const host of hosts) {
      if (covers(host)) out.add(host);
      for (const site of subdomains(host)) out.add(site);
    }
    return [...out].sort();
  };
  return { covers, subdomains, restrict };
}

export function restrictToSites(hosts: readonly string[], sites: readonly string[]): string[] {
  return indexSites(sites).restrict(hosts);
}

/**
 * Работает ли защита во вкладке сайта host. Решает сайт вкладки, а не фрейма: фреймы других
 * сайтов на включённом сайте обрабатываются, на выключенном — нет.
 * host === null — адрес вкладки неизвестен или это не http(s): в режиме «selected» защиты нет,
 * в режиме «all» она есть (как раньше: белый список к такой вкладке не применить).
 */
export function isSiteProtected(scope: SiteScope, host: string | null): boolean {
  if (!scope.enabled) return false;
  if (scope.mode === 'selected') {
    return host !== null && findAllowlistEntry(host, scope.sites) !== null;
  }
  return host === null || findAllowlistEntry(host, scope.allowlist) === null;
}
