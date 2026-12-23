// Формат файла filters-meta.json, который сборка кладёт в расширение.
// Его читают страница настроек (версии списков, лицензии) и popup (граница block-правил).
import type { FilterListId } from './filter-lists.ts';

export const FILTERS_META_PATH = 'filters-meta.json';

export interface FilterListMeta {
  readonly id: FilterListId;
  readonly title: string;
  readonly homepage: string;
  readonly sourceUrl: string;
  readonly authors: string;
  readonly license: string;
  readonly licenseFiles: readonly string[];
  /** `! Version:` из заголовка списка. */
  readonly version: string | null;
  /** `! Last modified:` из заголовка списка. */
  readonly lastModified: string | null;
  /** Когда список был скачан (ISO 8601), null у собственного списка. */
  readonly downloadedAt: string | null;
  readonly rulesetPath: string;
  readonly ruleCount: number;
  /** Правила с id ≤ blockMaxId — блокирующие (для подсчёта заблокированного в popup). */
  readonly blockMaxId: number;
}

export interface FiltersMeta {
  readonly lists: readonly FilterListMeta[];
  /**
   * Динамические правила для entity-доменов (src/shared/entity-rules.ts): правила с id от firstId
   * до blockMaxId — блокирующие. Если блокирующих шаблонов нет, blockMaxId меньше firstId.
   */
  readonly entityRules: { readonly firstId: number; readonly blockMaxId: number };
}
