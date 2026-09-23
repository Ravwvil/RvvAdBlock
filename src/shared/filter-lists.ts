// Встроенные списки фильтров. Один список — один статический ruleset.

export type FilterListId = 'easylist' | 'easyprivacy' | 'ruadlist';

export interface FilterListDefinition {
  readonly id: FilterListId;
  readonly title: string;
  /** Откуда `npm run filters:update` скачивает список (только на этапе сборки). */
  readonly sourceUrl: string;
  readonly homepage: string;
  readonly authors: string;
  /** SPDX-выражение лицензии списка. */
  readonly license: string;
  /** Файлы из каталога licenses/ с текстами лицензий. */
  readonly licenseFiles: readonly string[];
  readonly enabledByDefault: boolean;
}

export const FILTER_LISTS: readonly FilterListDefinition[] = [
  {
    id: 'easylist',
    title: 'EasyList',
    sourceUrl: 'https://easylist.to/easylist/easylist.txt',
    homepage: 'https://easylist.to/',
    authors: 'The EasyList authors',
    license: 'GPL-3.0-or-later OR CC-BY-SA-3.0',
    licenseFiles: ['GPL-3.0.txt', 'CC-BY-SA-3.0.txt'],
    enabledByDefault: true,
  },
  {
    id: 'easyprivacy',
    title: 'EasyPrivacy',
    sourceUrl: 'https://easylist.to/easylist/easyprivacy.txt',
    homepage: 'https://easylist.to/',
    authors: 'The EasyList authors',
    license: 'GPL-3.0-or-later OR CC-BY-SA-3.0',
    licenseFiles: ['GPL-3.0.txt', 'CC-BY-SA-3.0.txt'],
    enabledByDefault: true,
  },
  {
    id: 'ruadlist',
    title: 'RU AdList',
    // Прежний адрес advblock.txt теперь перенаправляет сюда.
    sourceUrl: 'https://easylist-downloads.adblockplus.org/ruadlist.txt',
    homepage: 'https://forums.lanik.us/viewforum.php?f=102',
    authors: 'denis-ovs, Akuma (DemonSat), Radik245, Lain_13, dimisa',
    license: 'CC-BY-3.0',
    licenseFiles: ['CC-BY-3.0.txt'],
    enabledByDefault: true,
  },
];

export const FILTER_LIST_IDS: readonly FilterListId[] = FILTER_LISTS.map((l) => l.id);

export function isFilterListId(value: unknown): value is FilterListId {
  return typeof value === 'string' && (FILTER_LIST_IDS as readonly string[]).includes(value);
}
