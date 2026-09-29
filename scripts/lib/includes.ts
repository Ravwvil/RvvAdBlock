// Разворачивание директив `!#include <файл>` (синтаксис uBlock Origin) при `npm run filters:update`.
// Включаемый файл скачивается и вставляется на место директивы, поэтому в filters/raw/ лежит
// один самодостаточный файл, а сборка по-прежнему не ходит в сеть.
import { classifyLines } from '../../src/converter/preprocess.ts';

const INCLUDE_RE = /^!#include\s+(\S+)$/;

/** Включаемый файл может сам содержать !#include, но не глубже этого. */
export const MAX_INCLUDE_DEPTH = 2;

export type TextFetcher = (url: string) => Promise<{ text: string; finalUrl: string }>;

export interface ExpandedList {
  readonly text: string;
  /** Адреса скачанных включаемых файлов (для метаданных списка). */
  readonly includes: string[];
}

/**
 * Адрес включаемого файла. Как в uBlock Origin, допустимы только файлы из каталога самого
 * списка (и его подкаталогов) на том же сервере; иначе — null.
 */
export function resolveInclude(path: string, listUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(path, listUrl);
  } catch {
    return null;
  }
  const dir = new URL('.', listUrl);
  if (url.origin !== dir.origin || !url.pathname.startsWith(dir.pathname)) return null;
  if (url.search !== '' || url.hash !== '') return null;
  return url.href;
}

/**
 * Заменяет каждую директиву !#include активной ветви содержимым файла, обрамлённым
 * комментариями. Директивы из ложных ветвей !#if (например, env_mobile) не скачиваются.
 */
export async function expandIncludes(
  text: string,
  listUrl: string,
  fetchText: TextFetcher,
  depth = 0,
): Promise<ExpandedList> {
  const lines = text.split(/\r?\n/);
  const kinds = classifyLines(lines);
  const out: string[] = [];
  const includes: string[] = [];
  for (const [index, line] of lines.entries()) {
    const directive = line.trim();
    const path = INCLUDE_RE.exec(directive)?.[1];
    if (!path) {
      out.push(line);
      continue;
    }
    if (kinds[index] !== 'active') {
      out.push(`! ${directive} — не скачан: условие !#if ложно для RvvAdBlock`);
      continue;
    }
    const url = resolveInclude(path, listUrl);
    if (!url) {
      throw new Error(`${listUrl}: ${directive} — разрешены только файлы из каталога списка`);
    }
    if (depth >= MAX_INCLUDE_DEPTH) {
      throw new Error(`${url}: слишком глубокая вложенность !#include`);
    }
    const fetched = await fetchText(url);
    const nested = await expandIncludes(fetched.text, fetched.finalUrl, fetchText, depth + 1);
    out.push(`! >>> ${directive} (${url})`, nested.text, `! <<< ${directive}`);
    includes.push(url, ...nested.includes);
  }
  return { text: out.join('\n'), includes };
}
