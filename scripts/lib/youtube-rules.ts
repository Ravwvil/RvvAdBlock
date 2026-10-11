// Правила uBlock Origin для YouTube, которые требуют JavaScript (scriptlets «##+js(…)»).
// Встроенный скрипт (src/youtube/) повторяет их логику вручную. Чтобы при обновлении списков было
// видно, что uBO поменял приёмы для YouTube, filters:update сохраняет эти правила в
// filters/raw/youtube-rules.txt — изменения видны в git diff. Сами правила расширение выполняет,
// только если в настройках выбрано «правила из списков» (см. youtubeRulesFrom).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preprocessLines } from '../../src/converter/preprocess.ts';
import { YOUTUBE_RULE_LISTS } from '../../src/shared/youtube.ts';
import { readRawList } from './raw-lists.ts';

export const YOUTUBE_RULES_FILE = 'youtube-rules.txt';
const YOUTUBE_HOST_RE = /^(?:[\w-]+\.)*(?:youtube|youtube-nocookie|youtubekids)\.com$/;
const SCRIPTLET_RE = /^([^#]*)#@?#\+js\(/;

/** Scriptlet, который применяется к YouTube (домен в списке без «~»). */
export function isYoutubeScriptlet(line: string): boolean {
  const text = line.trim();
  // Закомментированное правило — не правило, даже если в нём несколько доменов.
  const domains = text.startsWith('!') ? undefined : SCRIPTLET_RE.exec(text)?.[1];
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
  '! uBlock Origin (только ветви !#if для Chromium MV3). Файл пишет filters:update.',
  '! Встроенный скрипт src/youtube/ повторяет их логику вручную: если файл изменился (git diff),',
  '! сверьте src/youtube/ с новыми правилами.',
];

/**
 * Пересобирает filters/raw/youtube-rules.txt. Возвращает, сколько правил добавилось и ушло
 * по сравнению с прежним файлом.
 */
export function updateYoutubeRules(rawDir: string): { added: number; removed: number } {
  const rules = YOUTUBE_RULE_LISTS.flatMap((id) =>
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
