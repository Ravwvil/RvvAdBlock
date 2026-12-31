// Состояние rulesets, которое не выводится из настроек: какие списки Chrome не включил.
import { FILTER_LIST_IDS, type FilterListId } from './filter-lists.ts';

/**
 * Сохраняем прежний ключ в storage.local для совместимости. Он содержит идентификаторы
 * всех списков, чьи сетевые правила не включились, независимо от причины отказа API.
 */
export const NO_ROOM_KEY = 'rulesetsNoRoom';

export function normalizeFailedRulesets(value: unknown): FilterListId[] {
  if (!Array.isArray(value)) return [];
  return FILTER_LIST_IDS.filter((id) => value.includes(id));
}

/** Начальный статус и изменения за время жизни popup или страницы настроек. */
export async function watchFailedRulesets(show: (ids: FilterListId[]) => void): Promise<void> {
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    const status = changes[NO_ROOM_KEY];
    if (area !== 'local' || !status) return;
    changed = true;
    show(normalizeFailedRulesets(status.newValue));
  });
  const stored = await chrome.storage.local.get(NO_ROOM_KEY);
  // Сверка могла закончиться во время чтения. Событие уже принесло более свежий статус.
  if (!changed) show(normalizeFailedRulesets(stored[NO_ROOM_KEY]));
}
