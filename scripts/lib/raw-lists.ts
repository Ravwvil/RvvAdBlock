// Чтение и запись исходников списков фильтров (filters/raw/<id>.txt + <id>.meta.json).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FILTER_LISTS,
  type FilterListDefinition,
  type FilterListId,
} from '../../src/shared/filter-lists.ts';
import { sha256 } from './vendor.ts';

/** Каталог собственных списков (общий для всех профилей сборки). */
const CUSTOM_LISTS_DIR = join(import.meta.dirname, '..', '..', 'filters', 'custom');

/** Метаданные скачанного списка, сохраняются рядом с исходником. */
export interface RawListMeta {
  readonly id: FilterListId;
  readonly title: string;
  readonly sourceUrl: string;
  /** Момент скачивания (ISO 8601, UTC). */
  readonly downloadedAt: string;
  /** Значение `! Version:` из заголовка списка, если есть. */
  readonly version: string | null;
  /** Значение `! Last modified:` (или `! TimeUpdated:` у AdGuard) из заголовка списка. */
  readonly lastModified: string | null;
  /** sha256 и размер сохранённого файла (после разворачивания !#include). */
  readonly sha256: string;
  readonly bytes: number;
  readonly license: string;
  /** Файлы, подставленные на место директив !#include. */
  readonly includes?: readonly string[];
}

/** Меньше строк не бывает даже у самого короткого встроенного списка (uBlock Quick fixes). */
const MIN_LIST_LINES = 100;

/**
 * Защита от сохранения HTML-страницы ошибки или обрезанного файла вместо списка:
 * в заголовке списка должно быть `! Title:`. Возвращает текст ошибки или null.
 */
export function listTextProblem(text: string): string | null {
  const head = text.slice(0, 4096).toLowerCase();
  if (head.includes('<html') || head.includes('<!doctype')) return 'получена HTML-страница';
  if (!parseListHeader(text).has('title')) return 'в заголовке нет строки «! Title:»';
  const lines = text.split('\n').length;
  if (lines < MIN_LIST_LINES) return `подозрительно мало строк (${lines})`;
  return null;
}

export interface RawList {
  readonly meta: RawListMeta;
  readonly text: string;
}

/**
 * Разбирает строки заголовка вида `! Key: value` в начале файла (ключи — в нижнем регистре).
 * Строки `[Adblock Plus 2.0]` пропускаются; у AdGuard заголовок начинается с `! Checksum:`.
 */
export function parseListHeader(text: string): Map<string, string> {
  const header = new Map<string, string>();
  for (const line of text.split(/\r?\n/, 200)) {
    if (line.startsWith('[') || (line.trim() === '' && header.size === 0)) continue;
    if (!line.startsWith('!')) break;
    const m = /^!\s*([\w -]+?)\s*:\s*(.+?)\s*$/.exec(line);
    if (m?.[1] && m[2] && !header.has(m[1].toLowerCase())) header.set(m[1].toLowerCase(), m[2]);
  }
  return header;
}

/**
 * Собственный список (filters/custom/<id>.txt): один файл вместо пары «текст + метаданные».
 * Версия и дата изменения — из заголовка списка. Скачан он никогда, поэтому downloadedAt —
 * момент сборки: возраст списков в popup считается по самому старому, и свой список его не
 * увеличивает.
 */
function readCustomList(list: FilterListDefinition): RawList {
  const textPath = join(CUSTOM_LISTS_DIR, `${list.id}.txt`);
  if (!existsSync(textPath)) {
    throw new Error(`Нет собственного списка "${list.id}" в ${CUSTOM_LISTS_DIR}.`);
  }
  const text = readFileSync(textPath, 'utf8');
  const header = parseListHeader(text);
  return {
    meta: {
      id: list.id,
      title: list.title,
      sourceUrl: list.sourceUrl,
      downloadedAt: new Date().toISOString(),
      version: header.get('version') ?? null,
      lastModified: header.get('last modified') ?? null,
      sha256: sha256(Buffer.from(text, 'utf8')),
      bytes: Buffer.byteLength(text, 'utf8'),
      license: list.license,
    },
    text,
  };
}

/**
 * dir — filters/raw (или фикстуры e2e); собственный список берётся из filters/custom/ и от dir
 * не зависит.
 */
export function readRawList(dir: string, id: FilterListId): RawList {
  const definition = FILTER_LISTS.find((list) => list.id === id);
  if (definition?.custom) return readCustomList(definition);
  const textPath = join(dir, `${id}.txt`);
  const metaPath = join(dir, `${id}.meta.json`);
  if (!existsSync(textPath) || !existsSync(metaPath)) {
    throw new Error(
      `Нет исходника списка "${id}" в ${dir}. Выполните \`npm run filters:update\` ` +
        `(нужен доступ в интернет) или восстановите файлы из git.`,
    );
  }
  return {
    meta: JSON.parse(readFileSync(metaPath, 'utf8')) as RawListMeta,
    text: readFileSync(textPath, 'utf8'),
  };
}

/**
 * Сохраняет скачанный список и его метаданные. text — текст после разворачивания !#include,
 * headerOf — текст самого списка: заголовок берётся из него, а не из включаемых файлов.
 */
export function writeRawList(
  dir: string,
  list: FilterListDefinition,
  text: string,
  source: {
    readonly finalUrl: string;
    readonly headerOf: string;
    readonly includes: readonly string[];
  },
): RawListMeta {
  const bytes = Buffer.from(text, 'utf8');
  const header = parseListHeader(source.headerOf);
  const meta: RawListMeta = {
    id: list.id,
    title: list.title,
    sourceUrl: source.finalUrl,
    downloadedAt: new Date().toISOString(),
    version: header.get('version') ?? null,
    lastModified: header.get('last modified') ?? header.get('timeupdated') ?? null,
    sha256: sha256(bytes),
    bytes: bytes.length,
    license: list.license,
    ...(source.includes.length > 0 ? { includes: source.includes } : {}),
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${list.id}.txt`), bytes);
  writeFileSync(join(dir, `${list.id}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  return meta;
}
