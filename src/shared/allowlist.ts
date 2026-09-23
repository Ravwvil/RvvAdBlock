// Белый список сайтов: разбор ввода пользователя и поиск записи, которая покрывает хост.
import { hostnameChain } from './domain.ts';
import { canonicalAllowlistHost } from './settings.ts';

/** Разумный предел размера белого списка (одно динамическое правило с requestDomains). */
export const MAX_ALLOWLIST_ENTRIES = 5000;

export type AllowlistInputError = 'empty' | 'wildcard' | 'scheme' | 'port' | 'path' | 'invalid';

export type AllowlistInput =
  | { readonly ok: true; readonly host: string }
  | { readonly ok: false; readonly error: AllowlistInputError };

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Принимает домен («example.com», «пример.рф») или адрес страницы («https://example.com/page»).
 * Из адреса берётся только hostname. У голого домена порты, пути и маски «*» не допускаются.
 */
export function parseAllowlistInput(input: string): AllowlistInput {
  const text = input.trim();
  if (text === '') return { ok: false, error: 'empty' };
  if (text.includes('*')) return { ok: false, error: 'wildcard' };

  let host: string;
  if (SCHEME_RE.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return { ok: false, error: 'invalid' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, error: 'scheme' };
    }
    host = url.hostname;
  } else {
    if (/[/?#]/.test(text)) return { ok: false, error: 'path' };
    if (/:\d*$/.test(text)) return { ok: false, error: 'port' };
    host = text;
  }
  const canonical = canonicalAllowlistHost(host);
  return canonical ? { ok: true, host: canonical } : { ok: false, error: 'invalid' };
}

/** Самая специфичная запись белого списка, которая покрывает host (сам домен или родительский). */
export function findAllowlistEntry(host: string, allowlist: readonly string[]): string | null {
  const entries = new Set(allowlist);
  for (const candidate of hostnameChain(host.toLowerCase())) {
    if (entries.has(candidate)) return candidate;
  }
  return null;
}
