// Схема настроек в chrome.storage.local. Это единственный источник правды:
// service worker может быть остановлен в любой момент и при следующем запуске
// восстанавливает состояние DNR отсюда.
import { isIpAddress, isValidHostname, userHostOf } from './domain.ts';
import { FILTER_LIST_IDS, FILTER_LISTS, type FilterListId } from './filter-lists.ts';
import type { SiteMode } from './site-scope.ts';

export const SETTINGS_KEY = 'settings';
export const SETTINGS_SCHEMA_VERSION = 1;

export interface Settings {
  readonly schemaVersion: typeof SETTINGS_SCHEMA_VERSION;
  /** Глобальный выключатель защиты. */
  readonly enabled: boolean;
  readonly mode: SiteMode;
  /** Режим «selected»: сайты, где защита включена. Тот же вид, что у белого списка. */
  readonly sites: readonly string[];
  /** Режим «all»: белый список — hostname в punycode, без «www.», отсортирован, без повторов. */
  readonly allowlist: readonly string[];
  /** Включён ли встроенный список фильтров. */
  readonly rulesets: Readonly<Record<FilterListId, boolean>>;
  /** Убирать рекламу из плеера YouTube. */
  readonly youtubeAds: boolean;
  /**
   * Чем её убирать: false — встроенным скриптом (src/youtube/), true — правилами uBlock Origin из
   * списков (скриптлеты, как на остальных сайтах).
   */
  readonly youtubeFromLists: boolean;
  /** Выполнять скриптлеты из встроенных списков (src/scriptlets/). */
  readonly scriptlets: boolean;
  /** Закрывать вкладки, открытые страницей, по фильтрам $popup встроенных списков. */
  readonly popups: boolean;
}

export function defaultSettings(): Settings {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    enabled: true,
    mode: 'selected',
    sites: [],
    allowlist: [],
    rulesets: Object.fromEntries(FILTER_LISTS.map((l) => [l.id, l.enabledByDefault])) as Record<
      FilterListId,
      boolean
    >,
    youtubeAds: true,
    youtubeFromLists: false,
    scriptlets: true,
    popups: true,
  };
}

/** Ключ chrome.storage.session: сверка настроек с DNR и регистрациями не завершилась — повторить. */
export const RECONCILE_PENDING_KEY = 'reconcilePending';

/** Списки, включённые в настройках, в порядке приоритета (общий выключатель не учитывается). */
export function enabledLists(settings: Pick<Settings, 'rulesets'>): FilterListId[] {
  return FILTER_LIST_IDS.filter((id) => settings.rulesets[id]);
}

/**
 * Приводит запись белого списка к каноническому виду: punycode, нижний регистр, без «www.».
 * В отличие от фильтров списков, принимает домен из одной метки («localhost», «intranet») и
 * IP-адреса, включая IPv6, — иначе с локального сервера разработчика не снять защиту.
 */
export function canonicalAllowlistHost(host: string): string | null {
  const ascii = userHostOf(host);
  if (!ascii || (!isIpAddress(ascii) && !isValidHostname(ascii, { allowSingleLabel: true }))) {
    return null;
  }
  return ascii.startsWith('www.') && ascii.split('.').length > 2 ? ascii.slice(4) : ascii;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Проверяет и нормализует данные из хранилища. Некорректные поля заменяются значениями
 * по умолчанию — повреждённое хранилище не должно ломать расширение.
 */
export function normalizeSettings(raw: unknown): Settings {
  const defaults = defaultSettings();
  if (!isRecord(raw)) return defaults;

  const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled;

  // Поля режима появились позже: у прежних установок их нет — действует режим по умолчанию.
  const mode: SiteMode = raw.mode === 'all' || raw.mode === 'selected' ? raw.mode : defaults.mode;
  const hostList = (value: unknown): string[] => {
    const hosts = new Set<string>();
    if (Array.isArray(value)) {
      for (const entry of value) {
        const host = typeof entry === 'string' ? canonicalAllowlistHost(entry) : null;
        if (host) hosts.add(host);
      }
    }
    return [...hosts].sort();
  };

  const rulesets = { ...defaults.rulesets };
  if (isRecord(raw.rulesets)) {
    for (const list of FILTER_LISTS) {
      const value = raw.rulesets[list.id];
      if (typeof value === 'boolean') rulesets[list.id] = value;
    }
  }

  // Поле появилось позже: в старых настройках его нет — значит, действует значение по умолчанию.
  const youtubeAds = typeof raw.youtubeAds === 'boolean' ? raw.youtubeAds : defaults.youtubeAds;
  const youtubeFromLists =
    typeof raw.youtubeFromLists === 'boolean' ? raw.youtubeFromLists : defaults.youtubeFromLists;
  const scriptlets = typeof raw.scriptlets === 'boolean' ? raw.scriptlets : defaults.scriptlets;
  const popups = typeof raw.popups === 'boolean' ? raw.popups : defaults.popups;

  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    enabled,
    mode,
    sites: hostList(raw.sites),
    allowlist: hostList(raw.allowlist),
    rulesets,
    youtubeAds,
    youtubeFromLists,
    scriptlets,
    popups,
  };
}
