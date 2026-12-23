// Формат косметических данных, общий для сборки (генерация) и service worker (поиск).
//
// cosmetic/meta.json              — CosmeticMeta: исключения по доменам и сведения о списках
// cosmetic/generic-simple.json    — GenericSimpleFile: простые общие селекторы («.class», «#id»)
//                                   всех списков; применяются по содержимому страницы
// cosmetic/<list>.generic.css     — остальные общие селекторы списка без исключений (файл для
//                                   insertCSS)
// cosmetic/<list>.generic.without-<other>.css — они же без повторов из списка <other>
// cosmetic/<list>/sNN.json        — Shard: доменные селекторы и исключения, разбитые по хешу домена
import type { FilterListId } from './filter-lists.ts';
import { SURVEY_MAX_TOKEN_LENGTH } from './messages.ts';
import { hostKeys, type SuffixList } from './psl.ts';
import type { ProceduralFilter } from './procedural.ts';
import { matchesPattern } from './domain.ts';

export const COSMETIC_DIR = 'cosmetic';
export const COSMETIC_META_PATH = `${COSMETIC_DIR}/meta.json`;
export const COSMETIC_SIMPLE_PATH = `${COSMETIC_DIR}/generic-simple.json`;
export const COSMETIC_SHARD_COUNT = 16;

/** Объявление, которым скрываются элементы. Вместе с origin: "USER" страница не может его перебить. */
export const HIDE_DECLARATION = '{display:none!important}';

/**
 * Простой общий селектор — один класс или один id без экранирования. Таких девять из десяти, а на
 * отдельной странице из них встречаются единицы. Поэтому в страницу они попадают не все сразу, а
 * по её содержимому: content script сообщает, какие class и id на ней есть
 * (src/content/survey.ts), service worker вставляет CSS только для совпавших. Так же устроен uBO.
 */
export const SIMPLE_SELECTOR_RE = /^[.#]-?[A-Za-z_][\w-]*$/;

/** Длиннее SURVEY_MAX_TOKEN_LENGTH content script class и id не сообщает. */
export function isSimpleSelector(selector: string): boolean {
  return selector.length <= SURVEY_MAX_TOKEN_LENGTH && SIMPLE_SELECTOR_RE.test(selector);
}

/** Простые общие селекторы всех списков (и безусловные, и с исключениями на отдельных доменах). */
export interface GenericSimpleFile {
  /** Списки по порядку битов маски: бит i — список lists[i]. */
  readonly lists: readonly FilterListId[];
  /** [маска списков, селекторы, которые есть ровно в этих списках]. */
  readonly groups: readonly (readonly [number, readonly string[]])[];
}

/** Таблица поиска простых селекторов, подготовленная для service worker. */
export interface SimpleIndex {
  readonly bits: ReadonlyMap<FilterListId, number>;
  /** Селектор → маска списков. */
  readonly masks: ReadonlyMap<string, number>;
  /**
   * Селектор в нижнем регистре → селекторы. Нужна страницам в режиме совместимости: там class и id
   * сравниваются без учёта регистра. Строится при первой надобности.
   */
  lower: Map<string, string[]> | null;
}

export function prepareSimpleIndex(file: GenericSimpleFile): SimpleIndex {
  const masks = new Map<string, number>();
  for (const [mask, selectors] of file.groups) {
    for (const selector of selectors) masks.set(selector, mask);
  }
  return { bits: new Map(file.lists.map((id, index) => [id, 1 << index])), masks, lower: null };
}

/**
 * Простые селекторы списков lists, чьи class или id встретились на странице. tokens — «.class» и
 * «#id» со страницы; quirks — страница в режиме совместимости (tokens тогда в нижнем регистре).
 * Возвращает селектор → маску тех включённых списков, в которых он есть.
 */
export function matchSimple(
  index: SimpleIndex,
  tokens: readonly string[],
  lists: readonly FilterListId[],
  quirks: boolean,
): Map<string, number> {
  let enabled = 0;
  for (const id of lists) enabled |= index.bits.get(id) ?? 0;
  const matched = new Map<string, number>();
  if (enabled === 0) return matched;
  const take = (selector: string): void => {
    const mask = (index.masks.get(selector) ?? 0) & enabled;
    if (mask !== 0) matched.set(selector, mask);
  };
  if (!quirks) {
    for (const token of tokens) take(token);
    return matched;
  }
  if (!index.lower) {
    index.lower = new Map();
    for (const selector of index.masks.keys()) {
      const key = selector.toLowerCase();
      const same = index.lower.get(key);
      if (same) same.push(selector);
      else index.lower.set(key, [selector]);
    }
  }
  for (const token of tokens) index.lower.get(token)?.forEach(take);
  return matched;
}

export interface CosmeticListMeta {
  /** Фильтр Блума для ключей всех шардов. Точное совпадение проверяем в самом шарде. */
  readonly domainIndex: readonly number[];
  /** Путь к CSS с непростыми общими селекторами без исключений или null, если их нет. */
  readonly genericFile: string | null;
  /**
   * Непростые общие селекторы, у которых есть исключения на отдельных доменах (применяются через
   * lookup). Простые — в GenericSimpleFile.
   */
  readonly conditional: readonly string[];
  /**
   * Список во многом повторяет общие селекторы списка list (AdGuard Base включает в себя EasyList).
   * Когда включены оба, вместо genericFile вставляется file — те же селекторы без повторов:
   * браузеру не приходится разбирать одно и то же дважды в каждом фрейме. null — повторяется всё.
   */
  readonly genericWithout?: { readonly list: FilterListId; readonly file: string | null };
}

export interface CosmeticMeta {
  readonly shardCount: number;
  /** Домены, где косметика отключена полностью ($elemhide, $document). */
  readonly elemhide: readonly string[];
  /** Домены, где отключены только общие селекторы ($generichide). */
  readonly generichide: readonly string[];
  /** Ключи-выражения («/…/») из шардов: хостом их не вычислить, с каждым он сверяется. */
  readonly patterns: readonly string[];
  readonly lists: Readonly<Record<FilterListId, CosmeticListMeta>>;
}

export interface ShardEntry {
  /** Селекторы, скрываемые на домене. */
  readonly h?: readonly string[];
  /** Исключения (#@#, ~domain): селекторы и ключи стилей и процедурных фильтров. */
  readonly x?: readonly string[];
  /** Стили: [ключ, CSS-правило «селектор{объявления}»]. */
  readonly s?: readonly (readonly [string, string])[];
  /** Процедурные фильтры: [ключ, фильтр] — выполняет content script. */
  readonly p?: readonly (readonly [string, ProceduralFilter])[];
}

/** Ключ — hostname (punycode), entity-ключ вида «google.*» или выражение «/…/». */
export type Shard = Readonly<Record<string, ShardEntry>>;

/** FNV-1a (32 бита). Один хеш на ключ для всех списков и для выбора шарда. */
export function cosmeticHash(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function shardIndex(key: string, shardCount = COSMETIC_SHARD_COUNT): number {
  return cosmeticHash(key) % shardCount;
}

// Каждый ключ выставляет три бита в одном 32-битном слове. Слово выбираем по остатку
// от деления, позиции битов — по трём группам из пяти старших битов хеша.
function domainBits(hash: number): number {
  return (1 << (hash >>> 27)) | (1 << ((hash >>> 22) & 31)) | (1 << ((hash >>> 17) & 31));
}

export function buildDomainIndex(keys: readonly string[]): number[] {
  // В среднем два ключа на слово. Пустому списку не нужны ни индекс, ни запросы к шардам.
  const words = Array<number>(Math.ceil(keys.length / 2)).fill(0);
  for (const key of keys) {
    const hash = cosmeticHash(key);
    const i = hash % words.length;
    words[i] = (words[i] ?? 0) | domainBits(hash);
  }
  return words;
}

/** false гарантирует отсутствие ключа. Коллизия стоит лишь одного лишнего чтения. */
export function mayHaveDomain(words: readonly number[], hash: number): boolean {
  if (!words.length) return false;
  const mask = domainBits(hash);
  return ((words[hash % words.length] ?? 0) & mask) === mask;
}

export function shardPath(listId: FilterListId, index: number): string {
  return `${COSMETIC_DIR}/${listId}/s${String(index).padStart(2, '0')}.json`;
}

export function genericCssPath(listId: FilterListId): string {
  return `${COSMETIC_DIR}/${listId}.generic.css`;
}

export function genericWithoutPath(listId: FilterListId, other: FilterListId): string {
  return `${COSMETIC_DIR}/${listId}.generic.without-${other}.css`;
}

/**
 * Файлы общих селекторов для набора включённых списков. Если список повторяет другой включённый,
 * берётся его файл без повторов; если тот выключен — полный.
 */
export function genericFilesFor(
  meta: Pick<CosmeticMeta, 'lists'>,
  lists: readonly FilterListId[],
): string[] {
  return lists.flatMap((id) => {
    const list = meta.lists[id] as CosmeticListMeta | undefined;
    if (!list) return [];
    const without = list.genericWithout;
    const file = without && lists.includes(without.list) ? without.file : list.genericFile;
    return file ?? [];
  });
}

/**
 * Ключи поиска для хоста: сам хост, все родительские домены и entity («site.*» — сайт на любом
 * публичном суффиксе, по списку суффиксов). «www.google.co.uk» → www.google.co.uk, google.co.uk,
 * co.uk, uk, www.google.*, google.* — и те выражения из patterns, под которые хост подходит.
 */
export function lookupKeys(
  host: string,
  suffixes: SuffixList,
  patterns: readonly string[],
): string[] {
  return [...hostKeys(host, suffixes), ...patterns.filter((key) => matchesPattern(key, host))];
}

/** true, если хост, один из его родительских доменов или его entity входит в набор. */
export function chainIntersects(
  host: string,
  domains: ReadonlySet<string>,
  suffixes: SuffixList,
): boolean {
  return hostKeys(host, suffixes).some((key) => domains.has(key));
}

/** CSS для списка селекторов: по правилу на селектор, чтобы один неудачный не отменял остальные. */
export function hideCss(selectors: Iterable<string>): string {
  let css = '';
  for (const selector of selectors) css += `${selector}${HIDE_DECLARATION}\n`;
  return css;
}
