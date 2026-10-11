// Файл с настройками: экспорт и импорт на странице настроек — для переноса в другой профиль или
// браузер. Файл создаётся и читается только по команде пользователя и никуда не отправляется.
import { MAX_ALLOWLIST_ENTRIES } from './allowlist.ts';
import { normalizeSettings, SETTINGS_SCHEMA_VERSION, type Settings } from './settings.ts';

/** Метка, по которой файл отличают от постороннего JSON. */
export const SETTINGS_FILE_APP = 'RvvAdBlock';
/** Файлы крупнее не разбираются: два списка по 5000 записей занимают меньше 300 КБ. */
export const SETTINGS_FILE_MAX_LENGTH = 1024 * 1024;

export interface SettingsFile {
  readonly app: typeof SETTINGS_FILE_APP;
  readonly schemaVersion: number;
  /** Когда файл создан (ISO 8601) — для человека, при импорте не используется. */
  readonly exportedAt: string;
  readonly settings: Settings;
}

/** Коды совпадают с ключами локализации в _locales. */
export type SettingsFileError =
  'importTooLarge' | 'importNotJson' | 'importNotOurs' | 'importNewer' | 'importTooMany';

export type ParsedSettingsFile =
  | {
      readonly ok: true;
      readonly settings: Settings;
      /** Сколько записей списков сайтов пропущено: некорректные и повторы. */
      readonly skipped: number;
    }
  | { readonly ok: false; readonly error: SettingsFileError };

export function settingsFile(settings: Settings, now: Date): SettingsFile {
  return {
    app: SETTINGS_FILE_APP,
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    settings,
  };
}

/** Имя файла экспорта с датой: rvvadblock-settings-2026-10-11.json. */
export function settingsFileName(now: Date): string {
  return `rvvadblock-settings-${now.toISOString().slice(0, 10)}.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Разбирает текст файла. Настройки проходят ту же нормализацию, что и данные из хранилища:
 * неизвестные поля и списки отбрасываются, записи сайтов приводятся к каноническому виду.
 * Файл без основных полей отклоняется целиком: иначе импорт молча заменил бы все настройки
 * значениями по умолчанию.
 */
export function parseSettingsFile(text: string): ParsedSettingsFile {
  if (text.length > SETTINGS_FILE_MAX_LENGTH) return { ok: false, error: 'importTooLarge' };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'importNotJson' };
  }
  if (!isRecord(data) || data.app !== SETTINGS_FILE_APP || !isRecord(data.settings)) {
    return { ok: false, error: 'importNotOurs' };
  }
  const version = data.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return { ok: false, error: 'importNotOurs' };
  }
  // Файл новее расширения: в нём могут быть поля, смысла которых эта версия не знает.
  if (version > SETTINGS_SCHEMA_VERSION) return { ok: false, error: 'importNewer' };
  const raw = data.settings;
  if (
    typeof raw.enabled !== 'boolean' ||
    !Array.isArray(raw.sites) ||
    !Array.isArray(raw.allowlist)
  ) {
    return { ok: false, error: 'importNotOurs' };
  }
  const settings = normalizeSettings(raw);
  if (
    settings.sites.length > MAX_ALLOWLIST_ENTRIES ||
    settings.allowlist.length > MAX_ALLOWLIST_ENTRIES
  ) {
    return { ok: false, error: 'importTooMany' };
  }
  const skipped =
    raw.sites.length + raw.allowlist.length - settings.sites.length - settings.allowlist.length;
  return { ok: true, settings, skipped };
}
