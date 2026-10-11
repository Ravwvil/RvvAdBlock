// Изменение настроек: запрос → новая версия настроек → chrome.storage → reconcile() (DNR, скрипты
// и значок). Один путь и для страниц расширения (rpc.ts), и для сочетания клавиш (commands.ts).
import { MAX_ALLOWLIST_ENTRIES, parseAllowlistInput } from '../shared/allowlist.ts';
import { isSameOrSubdomain } from '../shared/domain.ts';
import { RpcError, type UiRequest } from '../shared/messages.ts';
import { normalizeSettings, type Settings } from '../shared/settings.ts';
import { findAllowlistEntry } from '../shared/site-scope.ts';
import type { Schedule } from './queue.ts';
import { reconcile } from './reconcile.ts';
import { loadSettings, saveSettings } from './settings-store.ts';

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
  return list.filter((entry) => !isSameOrSubdomain(lower, entry));
}

function applyRequest(settings: Settings, request: UiRequest): Settings {
  switch (request.type) {
    case 'getSettings':
      return settings;
    case 'setEnabled':
      return { ...settings, enabled: request.enabled };
    case 'setMode':
      return { ...settings, mode: request.mode };
    case 'allowSite':
      return { ...settings, allowlist: withHost(settings.allowlist, request.host) };
    case 'disallowSite':
      return { ...settings, allowlist: withoutCovering(settings.allowlist, request.host) };
    case 'removeAllowlistEntry':
      return {
        ...settings,
        allowlist: settings.allowlist.filter((entry) => entry !== request.host.toLowerCase()),
      };
    case 'enableSite':
      return { ...settings, sites: withHost(settings.sites, request.host) };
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

/**
 * Меняет настройки в общей очереди. Запрос выбирается по текущим настройкам уже в очереди, чтобы
 * два быстрых нажатия не приняли решение по одному и тому же состоянию. Возвращает настройки после
 * запроса или null, если choose решил ничего не менять.
 */
export function changeSettings(
  schedule: Schedule,
  choose: (current: Settings) => UiRequest | null,
): Promise<Settings | null> {
  return schedule(async () => {
    const current = await loadSettings();
    const request = choose(current);
    if (!request) return null;
    if (request.type === 'getSettings') return current;
    const next = await saveSettings(applyRequest(current, request));
    await reconcile(next);
    return next;
  });
}
