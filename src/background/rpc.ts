// Обработка запросов от страниц расширения: чтение и изменение настроек.
// Каждое изменение: новая версия настроек → chrome.storage → reconcile() (DNR и значок).
// Тем же путём настройки меняет сочетание клавиш (src/background/commands.ts).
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
    case 'setYoutubeFromLists':
    case 'setScriptlets':
    case 'setPopups':
      return typeof m.enabled === 'boolean';
    case 'allowSite':
    case 'disallowSite':
    case 'removeAllowlistEntry':
    case 'enableSite':
    case 'disableSite':
    case 'removeSiteEntry':
      return typeof m.host === 'string' && m.host.length <= 2048;
    case 'setMode':
      return m.mode === 'selected' || m.mode === 'all';
    case 'setRulesetEnabled':
      return isFilterListId(m.id) && typeof m.enabled === 'boolean';
    case 'importSettings':
      return typeof m.settings === 'object' && m.settings !== null;
    default:
      return false;
  }
}

/** Добавляет сайт в список (белый список или список включённых сайтов). */
function withHost(list: readonly string[], input: string): readonly string[] {
  const parsed = parseAllowlistInput(input);
  if (!parsed.ok) throw new RpcError('errorInvalidHost');
  if (findAllowlistEntry(parsed.host, list) === parsed.host) return list;
  if (list.length >= MAX_ALLOWLIST_ENTRIES) throw new RpcError('errorAllowlistFull');
  return [...list, parsed.host];
}

/** Убирает все записи, которые покрывают хост: иначе сайт остался бы в списке. */
function withoutCovering(list: readonly string[], host: string): readonly string[] {
  const lower = host.toLowerCase();
  return list.filter((entry) => findAllowlistEntry(lower, [entry]) === null);
}

function applyRequest(settings: Settings, request: UiRequest): Settings {
  switch (request.type) {
    case 'getSettings':
      return settings;
    case 'setEnabled':
      return { ...settings, enabled: request.enabled };
    case 'setMode':
      return { ...settings, mode: request.mode };
    case 'allowSite': {
      const allowlist = withHost(settings.allowlist, request.host);
      return allowlist === settings.allowlist ? settings : { ...settings, allowlist };
    }
    case 'disallowSite':
      return { ...settings, allowlist: withoutCovering(settings.allowlist, request.host) };
    case 'removeAllowlistEntry':
      return {
        ...settings,
        allowlist: settings.allowlist.filter((entry) => entry !== request.host.toLowerCase()),
      };
    case 'enableSite': {
      const sites = withHost(settings.sites, request.host);
      return sites === settings.sites ? settings : { ...settings, sites };
    }
    case 'disableSite':
      return { ...settings, sites: withoutCovering(settings.sites, request.host) };
    case 'removeSiteEntry':
      return {
        ...settings,
        sites: settings.sites.filter((entry) => entry !== request.host.toLowerCase()),
      };
    case 'setRulesetEnabled':
      return { ...settings, rulesets: { ...settings.rulesets, [request.id]: request.enabled } };
    case 'setYoutubeAds':
      return { ...settings, youtubeAds: request.enabled };
    case 'setYoutubeFromLists':
      return { ...settings, youtubeFromLists: request.enabled };
    case 'setScriptlets':
      return { ...settings, scriptlets: request.enabled };
    case 'setPopups':
      return { ...settings, popups: request.enabled };
    case 'importSettings': {
      // Страница настроек файл уже проверила; здесь — та же нормализация и предел ещё раз:
      // service worker не полагается на то, что запрос собран правильно.
      const imported = normalizeSettings(request.settings);
      if (
        imported.sites.length > MAX_ALLOWLIST_ENTRIES ||
        imported.allowlist.length > MAX_ALLOWLIST_ENTRIES
      ) {
        throw new RpcError('errorAllowlistFull');
      }
      return imported;
    }
  }
}

/** Применяет запрос к текущим настройкам; вызывается внутри общей очереди. */
async function change(current: Settings, request: UiRequest): Promise<Settings> {
  if (request.type === 'getSettings') return current;
  const next = normalizeSettings(applyRequest(current, request));
  await saveSettings(next);
  await reconcile(next);
  return next;
}

/**
 * Изменение настроек изнутри service worker. Запрос выбирается по текущим настройкам уже в
 * очереди, чтобы два быстрых нажатия не приняли решение по одному и тому же состоянию.
 * Возвращает новые настройки или null, если choose решил ничего не менять.
 */
export function changeSettings(
  queue: SerialQueue,
  choose: (current: Settings) => UiRequest | null,
): Promise<Settings | null> {
  return queue.run(async () => {
    const current = await loadSettings();
    const request = choose(current);
    return request ? change(current, request) : null;
  });
}

export async function handleUiRequest(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  queue: SerialQueue,
): Promise<UiResponse> {
  if (!isExtensionPage(sender)) return { ok: false, error: 'errorForbidden' };
  if (!isUiRequest(message)) return { ok: false, error: 'errorBadRequest' };
  try {
    const settings = await queue.run(async () => change(await loadSettings(), message));
    return { ok: true, settings };
  } catch (error) {
    if (error instanceof RpcError) return { ok: false, error: error.code };
    console.error('Ошибка обработки запроса', message.type, error);
    return { ok: false, error: 'errorUnknown' };
  }
}
