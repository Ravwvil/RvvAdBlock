// Состояние rulesets, которое не выводится из настроек: какие списки Chrome не включил.
import { FILTER_LIST_IDS, type FilterListId } from './filter-lists.ts';

/**
 * Ключ в storage.local: списки, чьи сетевые правила не поместились в общий лимит статических
 * правил Chrome (его делят все расширения). Пишет service worker, читает страница настроек.
 */
export const NO_ROOM_KEY = 'rulesetsNoRoom';

export function normalizeNoRoom(value: unknown): FilterListId[] {
  if (!Array.isArray(value)) return [];
  return FILTER_LIST_IDS.filter((id) => value.includes(id));
}
