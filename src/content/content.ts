// Content script: просит service worker применить косметику к этому документу. Данных фильтров
// здесь нет: стили вставляет сам service worker через chrome.scripting.insertCSS, а в ответ
// присылает процедурные фильтры для этой страницы (если они есть) — их выполняет движок
// src/content/procedural.ts.
//
// Скрипт работает в каждом фрейме каждого сайта, поэтому сначала сам читает настройки и на
// сайтах, где защита выключена, не делает ничего — даже не будит service worker.
import { isSiteProtected, type SiteScope } from '../shared/site-scope.ts';
import type { CosmeticRequest } from '../shared/messages.ts';
import type { ProceduralFilter } from '../shared/procedural.ts';
import { startProcedural } from './procedural.ts';

/** Случайное имя атрибута-маркера для процедурных фильтров этого документа. */
function randomToken(): string {
  const values = crypto.getRandomValues(new Uint32Array(3));
  return `rvv${Array.from(values, (v) => v.toString(36).padStart(7, '0')).join('')}`;
}

const token = randomToken();
const request: CosmeticRequest = { type: 'cosmetic:request', token };

function onResponse(response: unknown): void {
  const procedural = (response as { procedural?: unknown } | undefined)?.procedural;
  if (Array.isArray(procedural) && procedural.length > 0) {
    startProcedural(procedural as ProceduralFilter[], token);
  }
}

/** Хост из origin; null — не http(s) (about:blank верхнего уровня, file: и т. п.). */
function hostOfOrigin(origin: string | undefined): string | null {
  const m = /^https?:\/\/(\[[^\]]+\]|[^/:]+)/.exec(origin ?? '');
  return m?.[1] ? m[1].toLowerCase().replace(/\.$/, '') : null;
}

/** Сайт вкладки: для фрейма — самый внешний предок, для about:blank и srcdoc origin наследуется. */
function tabHost(): string | null {
  const ancestors = location.ancestorOrigins;
  return hostOfOrigin(ancestors.length > 0 ? ancestors[ancestors.length - 1] : location.origin);
}

/**
 * Настройки из хранилища без полной нормализации: нужны только поля области действия.
 * Service worker проверяет то же самое по нормализованным настройкам; здесь — быстрый отсев.
 */
function scopeOf(raw: unknown): SiteScope {
  const value = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const hosts = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string') : [];
  return {
    enabled: value.enabled !== false,
    mode: value.mode === 'all' ? 'all' : 'selected',
    sites: hosts(value.sites),
    allowlist: hosts(value.allowlist),
  };
}

async function start(): Promise<void> {
  // Ключ совпадает с SETTINGS_KEY (src/shared/settings.ts); сам модуль сюда не подключается,
  // чтобы content script оставался маленьким.
  const stored = await chrome.storage.local.get('settings');
  if (!isSiteProtected(scopeOf(stored.settings), tabHost())) return;
  onResponse(await chrome.runtime.sendMessage(request));
}

start().catch(() => {
  // Расширение перезагружено или обновлено — контекст content script недействителен.
});
