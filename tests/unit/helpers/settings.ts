import { FILTER_LISTS, type FilterListId } from '../../../src/shared/filter-lists.ts';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';

/** Списки, включённые по умолчанию (два списка AdGuard по умолчанию выключены). */
export const DEFAULT_LIST_IDS = FILTER_LISTS.filter((list) => list.enabledByDefault).map(
  (list) => list.id,
);

/** Включённые по умолчанию списки, кроме перечисленных, по алфавиту. */
export const defaultListsExcept = (...off: FilterListId[]): string[] =>
  DEFAULT_LIST_IDS.filter((id) => !off.includes(id)).sort();

/** Настройки по умолчанию (режим «только на выбранных сайтах») с изменениями. */
export const defaultsWith = (patch: Partial<Settings> = {}): Settings => ({
  ...defaultSettings(),
  ...patch,
});

/** То же в режиме «везде, кроме белого списка»: так написано большинство тестов. */
export const allModeWith = (patch: Partial<Settings> = {}): Settings =>
  defaultsWith({ mode: 'all', ...patch });
