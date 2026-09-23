// Вызовы service worker со страниц расширения.
import type { ErrorCode, UiRequest, UiResponse } from '../shared/messages.ts';
import type { Settings } from '../shared/settings.ts';
import type { FiltersMeta } from '../shared/filters-meta.ts';
import { FILTERS_META_PATH } from '../shared/filters-meta.ts';

export class RpcError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

export async function call(request: UiRequest): Promise<Settings> {
  let response: UiResponse | undefined;
  try {
    response = await chrome.runtime.sendMessage<UiRequest, UiResponse | undefined>(request);
  } catch {
    throw new RpcError('errorUnknown');
  }
  if (!response) throw new RpcError('errorUnknown');
  if (!response.ok) throw new RpcError(response.error);
  return response.settings;
}

export function errorCode(error: unknown): ErrorCode {
  return error instanceof RpcError ? error.code : 'errorUnknown';
}

/** Метаданные встроенных списков (версии, лицензии, границы block-правил). */
export async function loadFiltersMeta(): Promise<FiltersMeta> {
  const response = await fetch(chrome.runtime.getURL(FILTERS_META_PATH));
  return (await response.json()) as FiltersMeta;
}
