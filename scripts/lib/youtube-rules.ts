// Правила uBlock Origin для YouTube, которые требуют JavaScript (scriptlets «##+js(…)»).
// Расширение их не выполняет: src/youtube/ повторяет их логику вручную. Чтобы при обновлении
// списков было видно, что uBO поменял приёмы для YouTube, filters:update сохраняет эти правила
// в filters/raw/youtube-rules.txt — изменения видны в git diff.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preprocessLines } from '../../src/converter/preprocess.ts';
import type { FilterListId } from '../../src/shared/filter-lists.ts';
import { readRawList } from './raw-lists.ts';

export const YOUTUBE_RULES_FILE = 'youtube-rules.txt';
/** Списки uBO, из которых берутся правила. */
const UBO_LISTS: readonly FilterListId[] = ['ublock', 'ublockfixes'];

const YOUTUBE_HOST_RE = /^(?:[\w-]+\.)*(?:youtube|youtube-nocookie|youtubekids)\.com$/;
const SCRIPTLET_RE = /^([^#]*)#@?#\+js\(/;

/** Scriptlet, который применяется к YouTube (домен в списке без «~»). */
export function isYoutubeScriptlet(line: string): boolean {
  const domains = SCRIPTLET_RE.exec(line.trim())?.[1];
  if (domains === undefined) return false;
  return domains.split(',').some((domain) => YOUTUBE_HOST_RE.test(domain.trim()));
}

/** Строки правил для YouTube из активных для Chromium MV3 ветвей !#if. */
export function extractYoutubeRules(text: string): string[] {
  return preprocessLines(text.split(/\r?\n/))
    .lines.map((line) => line.trim())
    .filter(isYoutubeScriptlet);
}

const HEADER = [
  '! Правила uBlock Origin для YouTube, которые требуют JavaScript (+js), из встроенных списков',
  '! uBlock filters и Quick fixes (только ветви !#if для Chromium MV3). Файл пишет filters:update.',
  '! Расширение эти правила не выполняет: src/youtube/ повторяет их логику вручную. Если файл',
  '! изменился (git diff), сверьте src/youtube/ с новыми правилами.',
];

/**
 * Пересобирает filters/raw/youtube-rules.txt. Возвращает, сколько правил добавилось и ушло
 * по сравнению с прежним файлом.
 */
export function updateYoutubeRules(rawDir: string): { added: number; removed: number } {
  const rules = UBO_LISTS.flatMap((id) =>
    extractYoutubeRules(readRawList(rawDir, id).text).map((rule) => `${id}: ${rule}`),
  );
  const path = join(rawDir, YOUTUBE_RULES_FILE);
  const previous = existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('!'))
    : [];
  writeFileSync(path, [...HEADER, ...rules].join('\n') + '\n');
  const before = new Set(previous);
  const after = new Set(rules);
  return {
    added: rules.filter((rule) => !before.has(rule)).length,
    removed: previous.filter((rule) => !after.has(rule)).length,
  };
}
