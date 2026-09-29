// Чтение и запись исходников списков фильтров (filters/raw/<id>.txt + <id>.meta.json).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FilterListId } from '../../src/shared/filter-lists.ts';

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
export const MIN_LIST_LINES = 100;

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

export function readRawList(dir: string, id: FilterListId): RawList {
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
