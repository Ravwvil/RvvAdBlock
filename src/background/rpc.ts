// Обработка запросов от страниц расширения: чтение и изменение настроек.
// Каждое изменение: новая версия настроек → chrome.storage → reconcile() (DNR и значок).
import {
  findAllowlistEntry,
  MAX_ALLOWLIST_ENTRIES,
  parseAllowlistInput,
} from '../shared/allowlist.ts';
import { isFilterListId } from '../shared/filter-lists.ts';
import type { ErrorCode, UiRequest, UiResponse } from '../shared/messages.ts';
import { normalizeSettings, type Settings } from '../shared/settings.ts';
import type { SerialQueue } from './queue.ts';
import { reconcile } from './reconcile.ts';
import { loadSettings, saveSettings } from './settings-store.ts';

class RpcError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

/** Изменяющие запросы принимаются только со страниц самого расширения (не от content scripts). */
export function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  try {
    return new URL(sender.url).origin === new URL(chrome.runtime.getURL('/')).origin;
  } catch {
    return false;
  }
}

function isUiRequest(message: unknown): message is UiRequest {
  if (typeof message !== 'object' || message === null) return false;
  const m = message as Record<string, unknown>;
  switch (m.type) {
    case 'getSettings':
      return true;
    case 'setEnabled':
    case 'setYoutubeAds':
    case 'setScriptlets':
      return typeof m.enabled === 'boolean';
    case 'allowSite':
    case 'disallowSite':
    case 'removeAllowlistEntry':
      return typeof m.host === 'string' && m.host.length <= 2048;
    case 'setRulesetEnabled':
      return isFilterListId(m.id) && typeof m.enabled === 'boolean';
    default:
      return false;
  }
}

function applyRequest(settings: Settings, request: UiRequest): Settings {
  switch (request.type) {
    case 'getSettings':
      return settings;
    case 'setEnabled':
      return { ...settings, enabled: request.enabled };
    case 'allowSite': {
      const parsed = parseAllowlistInput(request.host);
      if (!parsed.ok) throw new RpcError('errorInvalidHost');
      if (findAllowlistEntry(parsed.host, settings.allowlist) === parsed.host) return settings;
      if (settings.allowlist.length >= MAX_ALLOWLIST_ENTRIES) {
        throw new RpcError('errorAllowlistFull');
      }
      return { ...settings, allowlist: [...settings.allowlist, parsed.host] };
    }
    case 'disallowSite': {
      // Убираем все записи, которые покрывают хост: иначе сайт останется в белом списке.
      const host = request.host.toLowerCase();
      const allowlist = settings.allowlist.filter(
        (entry) => findAllowlistEntry(host, [entry]) === null,
      );
      return { ...settings, allowlist };
    }
    case 'removeAllowlistEntry':
      return {
        ...settings,
        allowlist: settings.allowlist.filter((entry) => entry !== request.host.toLowerCase()),
      };
    case 'setRulesetEnabled':
      return { ...settings, rulesets: { ...settings.rulesets, [request.id]: request.enabled } };
    case 'setYoutubeAds':
      return { ...settings, youtubeAds: request.enabled };
    case 'setScriptlets':
      return { ...settings, scriptlets: request.enabled };
  }
}

export async function handleUiRequest(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  queue: SerialQueue,
): Promise<UiResponse> {
  if (!isExtensionPage(sender)) return { ok: false, error: 'errorForbidden' };
  if (!isUiRequest(message)) return { ok: false, error: 'errorBadRequest' };
  try {
    const settings = await queue.run(async () => {
      const current = await loadSettings();
      if (message.type === 'getSettings') return current;
      const next = normalizeSettings(applyRequest(current, message));
      await saveSettings(next);
      await reconcile(next);
      return next;
    });
    return { ok: true, settings };
  } catch (error) {
    if (error instanceof RpcError) return { ok: false, error: error.code };
    console.error('Ошибка обработки запроса', message.type, error);
    return { ok: false, error: 'errorUnknown' };
  }
}
