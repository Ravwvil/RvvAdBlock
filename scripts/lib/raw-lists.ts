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
  /** Значение `! Last modified:` из заголовка списка, если есть. */
  readonly lastModified: string | null;
  readonly sha256: string;
  readonly bytes: number;
  readonly license: string;
}

export interface RawList {
  readonly meta: RawListMeta;
  readonly text: string;
}

/** Разбирает строки заголовка вида `! Key: value` (только в начале файла). */
export function parseListHeader(text: string): Map<string, string> {
  const header = new Map<string, string>();
  for (const line of text.split(/\r?\n/, 200)) {
    if (line.startsWith('[')) continue;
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
