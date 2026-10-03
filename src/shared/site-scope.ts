// Где работает защита: общий ответ для service worker, content script и popup.
// Модуль намеренно не зависит от настроек и списков фильтров: его подключает content script,
// который выполняется в каждом фрейме каждого сайта и должен оставаться маленьким.
import { hostnameChain } from './domain.ts';

/**
 * Где работает защита: «selected» — только на сайтах из списка sites (по умолчанию: на остальных
 * расширение ничего не делает и не замедляет их), «all» — везде, кроме белого списка.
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
  const entries = new Set(allowlist);
  for (const candidate of hostnameChain(host.toLowerCase())) {
    if (entries.has(candidate)) return candidate;
  }
  return null;
}

/**
 * Какие из хостов относятся к включённым сайтам (для шаблонов регистрации скриптов в режиме
 * «selected»): хост внутри сайта (сам сайт или его поддомен) остаётся как есть; если же сайт —
 * поддомен хоста (правило для yandex.ru, включён music.yandex.ru), берётся сам сайт.
 */
export function restrictToSites(hosts: readonly string[], sites: readonly string[]): string[] {
  if (sites.length === 0) return [];
  const siteSet = new Set(sites);
  const hostSet = new Set(hosts);
  const out = new Set<string>();
  for (const host of hosts) {
    if (hostnameChain(host).some((parent) => siteSet.has(parent))) out.add(host);
  }
  for (const site of sites) {
    if (hostnameChain(site).some((parent) => hostSet.has(parent))) out.add(site);
  }
  return [...out].sort();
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
