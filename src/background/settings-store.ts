// Чтение и запись настроек в chrome.storage.local с кэшем в памяти service worker.
// Кэш — только оптимизация: после остановки SW он пуст и заполняется из хранилища заново.
import { normalizeSettings, SETTINGS_KEY, type Settings } from '../shared/settings.ts';

let cache: Promise<Settings> | null = null;

// Регистрируется синхронно при загрузке модуля (верхний уровень service worker).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && SETTINGS_KEY in changes) cache = null;
});

export function loadSettings(): Promise<Settings> {
  if (!cache) {
    const loading = chrome.storage.local
      .get(SETTINGS_KEY)
      .then((items) => normalizeSettings(items[SETTINGS_KEY]));
    cache = loading;
    // Ошибку не кэшируем — следующий вызов прочитает хранилище заново.
    loading.catch(() => {
      if (cache === loading) cache = null;
    });
  }
  return cache;
}

/** Сохраняет настройки в каноническом виде и возвращает их такими, какими они сохранены. */
export async function saveSettings(settings: Settings): Promise<Settings> {
  const normalized = normalizeSettings(settings);
  await chrome.storage.local.set({ [SETTINGS_KEY]: normalized });
  cache = Promise.resolve(normalized);
  return normalized;
}

/** true, если в хранилище ещё нет настроек (первая установка). */
export async function hasStoredSettings(): Promise<boolean> {
  const items = await chrome.storage.local.get(SETTINGS_KEY);
  return items[SETTINGS_KEY] !== undefined;
}
