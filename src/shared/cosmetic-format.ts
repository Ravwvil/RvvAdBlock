// Формат косметических данных, общий для сборки (генерация) и service worker (поиск).
//
// cosmetic/meta.json              — CosmeticMeta: исключения по доменам и сведения о списках
// cosmetic/<list>.generic.css     — общие селекторы списка без исключений (файл для insertCSS)
// cosmetic/<list>.generic.without-<other>.css — они же без повторов из списка <other>
// cosmetic/<list>/sNN.json        — Shard: доменные селекторы и исключения, разбитые по хешу домена
import type { FilterListId } from './filter-lists.ts';
import { hostKeys, type SuffixList } from './psl.ts';
import type { ProceduralFilter } from './procedural.ts';

export const COSMETIC_DIR = 'cosmetic';
export const COSMETIC_META_PATH = `${COSMETIC_DIR}/meta.json`;
export const COSMETIC_SHARD_COUNT = 16;

/** Объявление, которым скрываются элементы. Вместе с origin: "USER" страница не может его перебить. */
export const HIDE_DECLARATION = '{display:none!important}';

export interface CosmeticListMeta {
  /** Путь к CSS с общими селекторами без исключений или null, если их нет. */
  readonly genericFile: string | null;
  /** Общие селекторы, у которых есть исключения на отдельных доменах (применяются через lookup). */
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

/** Ключ — hostname (punycode) или entity-ключ вида «google.*». */
export type Shard = Readonly<Record<string, ShardEntry>>;

/** FNV-1a (32 бита) — быстрый детерминированный хеш для распределения доменов по шардам. */
export function shardIndex(key: string, shardCount = COSMETIC_SHARD_COUNT): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % shardCount;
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
 * co.uk, uk, www.google.*, google.*
 */
export function lookupKeys(host: string, suffixes: SuffixList): string[] {
  return hostKeys(host, suffixes);
}

/** true, если хост, один из его родительских доменов или его entity входит в набор. */
export function chainIntersects(
  host: string,
  domains: ReadonlySet<string>,
  suffixes: SuffixList,
): boolean {
  return lookupKeys(host, suffixes).some((key) => domains.has(key));
}

/** CSS для списка селекторов: по правилу на селектор, чтобы один неудачный не отменял остальные. */
export function hideCss(selectors: Iterable<string>): string {
  let css = '';
  for (const selector of selectors) css += `${selector}${HIDE_DECLARATION}\n`;
  return css;
}
