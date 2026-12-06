// Вызовы service worker со страниц расширения.
import {
  RpcError,
  type ErrorCode,
  type SiteInfoRequest,
  type UiRequest,
  type UiResponse,
} from '../shared/messages.ts';
import type { SiteInfo } from '../shared/site-info.ts';
import type { Settings } from '../shared/settings.ts';
import type { FiltersMeta } from '../shared/filters-meta.ts';
import { FILTERS_META_PATH } from '../shared/filters-meta.ts';

/**
 * Вызов изменения настроек. Возвращает настройки, которые действуют. Если service worker не смог
 * применить их сразу (они сохранены, сверка повторится при его следующем пробуждении), вызывает
 * onPending — страница показывает предупреждение вместо ошибки.
 */
export async function call(request: UiRequest, onPending?: () => void): Promise<Settings> {
  let response: UiResponse | undefined;
  try {
    response = await chrome.runtime.sendMessage<UiRequest, UiResponse | undefined>(request);
  } catch {
    throw new RpcError('errorUnknown');
  }
  if (!response) throw new RpcError('errorUnknown');
  if (!response.ok) throw new RpcError(response.error);
  if ('pending' in response && response.pending) onPending?.();
  return response.settings;
}

export function errorCode(error: unknown): ErrorCode {
  return error instanceof RpcError ? error.code : 'errorUnknown';
}

/** Что списки делают на сайте host; null — узнать не удалось. */
export async function siteInfo(host: string): Promise<SiteInfo | null> {
  try {
    const request: SiteInfoRequest = { type: 'siteInfo', host };
    return (await chrome.runtime.sendMessage<SiteInfoRequest, SiteInfo | null>(request)) ?? null;
  } catch {
    return null;
  }
}

/** Метаданные встроенных списков (версии, лицензии, границы block-правил). */
export async function loadFiltersMeta(): Promise<FiltersMeta> {
  const response = await fetch(chrome.runtime.getURL(FILTERS_META_PATH));
  return (await response.json()) as FiltersMeta;
}
