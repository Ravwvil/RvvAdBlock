// Возраст встроенных списков фильтров. Списки обновляются только вместе с расширением, поэтому
// popup и страница настроек показывают, давно ли они скачаны, и предупреждают, когда они устарели.
import type { FilterListId } from './filter-lists.ts';
import type { FilterListMeta } from './filters-meta.ts';

/** С какого возраста (в сутках) списки считаются устаревшими. */
export const STALE_AFTER_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ListsAge {
  /** Когда скачан самый старый из включённых списков (мс с начала эпохи). */
  readonly downloadedAt: number;
  /** Сколько полных суток прошло с тех пор. */
  readonly days: number;
  readonly stale: boolean;
}

/**
 * Возраст включённых списков на момент now. Считается по самому старому: списки можно обновлять
 * и по одному (filters:update --only=…). null — включённых списков нет или даты не разобрать.
 */
export function listsAge(
  lists: readonly Pick<FilterListMeta, 'id' | 'downloadedAt'>[],
  enabled: readonly FilterListId[],
  now: number,
): ListsAge | null {
  const times = lists
    .filter((list) => enabled.includes(list.id))
    .map((list) => Date.parse(list.downloadedAt))
    .filter((time) => !Number.isNaN(time));
  if (times.length === 0) return null;
  const downloadedAt = Math.min(...times);
  // Часы компьютера могут отставать от даты сборки — отрицательного возраста не бывает.
  const days = Math.max(0, Math.floor((now - downloadedAt) / DAY_MS));
  return { downloadedAt, days, stale: days >= STALE_AFTER_DAYS };
}
