// Формат косметических данных, общий для сборки (генерация) и service worker (поиск).
//
// cosmetic/meta.json              — CosmeticMeta: исключения по доменам и сведения о списках
// cosmetic/<list>.generic.css     — общие селекторы списка без исключений (файл для insertCSS)
// cosmetic/<list>/sNN.json        — Shard: доменные селекторы и исключения, разбитые по хешу домена
import { hostnameChain } from './domain.ts';
import { entityKeys } from './scriptlet-keys.ts';
import type { FilterListId } from './filter-lists.ts';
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

/**
 * Ключи поиска для хоста: сам хост, все родительские домены и entity-ключи — те же, что у
 * скриптлетов. «www.google.co.uk» → www.google.co.uk, google.co.uk, co.uk, uk, www.google.co.*,
 * www.google.*, www.*, google.co.*, google.*, co.*
 */
export function lookupKeys(host: string): string[] {
  const chain = hostnameChain(host);
  return [...new Set([...chain, ...entityKeys(chain)])];
}

/** true, если хост или один из его родительских доменов входит в набор. */
export function chainIntersects(host: string, domains: ReadonlySet<string>): boolean {
  return lookupKeys(host).some((key) => domains.has(key));
}

/** CSS для списка селекторов: по правилу на селектор, чтобы один неудачный не отменял остальные. */
export function hideCss(selectors: Iterable<string>): string {
  let css = '';
  for (const selector of selectors) css += `${selector}${HIDE_DECLARATION}\n`;
  return css;
}
