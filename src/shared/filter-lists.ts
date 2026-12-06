// Встроенные списки фильтров. Один список — один статический ruleset.
// Порядок — приоритет при нехватке места для правил DNR: гарантированные Chrome 30 000 правил
// достаются первым спискам (они включены в манифесте), остальные включаются из общего лимита
// Chrome, пока в нём есть место (см. src/background/reconcile.ts).

export type FilterListId =
  | 'easylist'
  | 'easyprivacy'
  | 'ruadlist'
  | 'adguardru'
  | 'ublock'
  | 'ublockfixes'
  | 'ublockunbreak'
  | 'ublockprivacy'
  | 'rucounters'
  | 'adguardtracking'
  | 'adguardurltracking'
  | 'adguardmobile'
  | 'adguardbase'
  | 'rvvadblock';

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
  /**
   * Список проекта, чьи скриптлеты считаются доверенными (uBO, AdGuard): только в таких
   * разрешены trusted-* скриптлеты — так делают и сами uBO и AdGuard.
   */
  readonly trusted: boolean;
  /**
   * Собственный список расширения (filters/custom/): лежит в репозитории как есть и не
   * скачивается при `npm run filters:update`. Его возраст не учитывается в popup: он меняется
   * вместе с кодом.
   */
  readonly custom?: true;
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
    trusted: false,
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
    trusted: false,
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
    trusted: false,
  },
  {
    id: 'adguardru',
    title: 'AdGuard Russian',
    // Сборка списка для Chromium MV3: директивы !#if для платформ AdGuard уже вычислены,
    // правила, невозможные в MV3 ($redirect и т. п.), убраны самим AdGuard.
    sourceUrl: 'https://filters.adtidy.org/extension/chromium-mv3/filters/1.txt',
    homepage: 'https://github.com/AdguardTeam/AdguardFilters',
    authors: 'AdGuard Team, AdguardFilters contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: true,
  },
  {
    id: 'ublock',
    title: 'uBlock filters',
    // Файл содержит !#include (filters-general.txt и др.) — filters:update их разворачивает.
    sourceUrl: 'https://ublockorigin.github.io/uAssets/filters/filters.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    authors: 'Raymond Hill, uBlock Origin (uAssets) contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: true,
  },
  {
    id: 'ublockfixes',
    title: 'uBlock filters – Quick fixes',
    sourceUrl: 'https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    authors: 'Raymond Hill, uBlock Origin (uAssets) contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: true,
  },
  {
    id: 'ublockunbreak',
    title: 'uBlock filters – Unbreak',
    // Исправления поломок сайтов, вызванных другими списками.
    sourceUrl: 'https://ublockorigin.github.io/uAssets/filters/unbreak.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    authors: 'Raymond Hill, uBlock Origin (uAssets) contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: true,
  },
  {
    id: 'ublockprivacy',
    title: 'uBlock filters – Privacy',
    sourceUrl: 'https://ublockorigin.github.io/uAssets/filters/privacy.txt',
    homepage: 'https://github.com/uBlockOrigin/uAssets',
    authors: 'Raymond Hill, uBlock Origin (uAssets) contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: true,
  },
  {
    id: 'rucounters',
    title: 'RU AdList: Counters',
    // Российские счётчики и параметры отслеживания в ссылках.
    sourceUrl: 'https://easylist-downloads.adblockplus.org/cntblock.txt',
    homepage: 'https://forums.lanik.us/viewforum.php?f=102',
    authors: 'DemonSat, denis-ovs, Lain_13, dimisa',
    license: 'CC-BY-3.0',
    licenseFiles: ['CC-BY-3.0.txt'],
    enabledByDefault: true,
    trusted: false,
  },
  {
    id: 'adguardtracking',
    title: 'AdGuard Tracking Protection',
    sourceUrl: 'https://filters.adtidy.org/extension/chromium-mv3/filters/3.txt',
    homepage: 'https://github.com/AdguardTeam/AdguardFilters',
    authors: 'AdGuard Team, AdguardFilters contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: true,
  },
  {
    id: 'adguardurltracking',
    title: 'AdGuard URL Tracking',
    // Удаление параметров отслеживания из адресов ($removeparam). Не блокировка рекламы, поэтому
    // по умолчанию выключен (решение владельца от 05.10.2026).
    sourceUrl: 'https://filters.adtidy.org/extension/chromium-mv3/filters/17.txt',
    homepage: 'https://github.com/AdguardTeam/AdguardFilters',
    authors: 'AdGuard Team, AdguardFilters contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: false,
    trusted: true,
  },
  {
    id: 'adguardmobile',
    title: 'AdGuard Mobile Ads',
    // Рекламные сети мобильных сайтов и приложений: на компьютере почти бесполезен, поэтому по
    // умолчанию выключен (решение владельца от 05.10.2026).
    sourceUrl: 'https://filters.adtidy.org/extension/chromium-mv3/filters/11.txt',
    homepage: 'https://github.com/AdguardTeam/AdguardFilters',
    authors: 'AdGuard Team, AdguardFilters contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: false,
    trusted: true,
  },
  {
    id: 'adguardbase',
    title: 'AdGuard Base',
    // Основной англоязычный список AdGuard. Включает в себя почти весь EasyList и добавляет своё:
    // общий CSS рядом с EasyList вставляется без повторов (см. genericWithout в cosmetic-format.ts).
    sourceUrl: 'https://filters.adtidy.org/extension/chromium-mv3/filters/2.txt',
    homepage: 'https://github.com/AdguardTeam/AdguardFilters',
    authors: 'AdGuard Team, AdguardFilters contributors',
    license: 'GPL-3.0-only',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: true,
  },
  {
    id: 'rvvadblock',
    title: 'RvvAdBlock',
    // Собственные правила: то, чего ещё нет во встроенных списках (filters/custom/rvvadblock.txt).
    sourceUrl: '',
    homepage: 'https://github.com/rawilkazeev/RvvAdBlock',
    authors: 'RvvAdBlock',
    license: 'GPL-3.0-or-later',
    licenseFiles: ['GPL-3.0.txt'],
    enabledByDefault: true,
    trusted: false,
    custom: true,
  },
];

export const FILTER_LIST_IDS: readonly FilterListId[] = FILTER_LISTS.map((l) => l.id);

export function isFilterListId(value: unknown): value is FilterListId {
  return typeof value === 'string' && (FILTER_LIST_IDS as readonly string[]).includes(value);
}
