import { describe, expect, it, vi } from 'vitest';
import { expandIncludes, resolveInclude, type TextFetcher } from '../../scripts/lib/includes.ts';
import { listTextProblem, parseListHeader } from '../../scripts/lib/raw-lists.ts';

const LIST_URL = 'https://example.org/assets/filters/filters.txt';

function fetcherFrom(files: Record<string, string>) {
  return vi.fn<TextFetcher>((url) => {
    const text = files[url];
    return text === undefined
      ? Promise.reject(new Error(`404 ${url}`))
      : Promise.resolve({ text, finalUrl: url });
  });
}

describe('resolveInclude', () => {
  it('разрешает файлы из каталога списка и его подкаталогов', () => {
    expect(resolveInclude('filters-general.txt', LIST_URL)).toBe(
      'https://example.org/assets/filters/filters-general.txt',
    );
    expect(resolveInclude('sub/a.txt', LIST_URL)).toBe(
      'https://example.org/assets/filters/sub/a.txt',
    );
  });

  it.each([
    '../secret.txt',
    '/assets/other.txt',
    'https://evil.example/filters.txt',
    '//evil.example/filters/a.txt',
    'a.txt?x=1',
  ])('отклоняет файл вне каталога списка: %s', (path) => {
    expect(resolveInclude(path, LIST_URL)).toBeNull();
  });
});

describe('expandIncludes', () => {
  it('подставляет содержимое на место директивы, обрамляя комментариями', async () => {
    const fetchText = fetcherFrom({
      'https://example.org/assets/filters/general.txt': '||general.example^\n##.general',
    });
    const result = await expandIncludes(
      '! Title: T\n||a.example^\n!#include general.txt\n||b.example^',
      LIST_URL,
      fetchText,
    );
    expect(result.text).toBe(
      [
        '! Title: T',
        '||a.example^',
        '! >>> !#include general.txt (https://example.org/assets/filters/general.txt)',
        '||general.example^',
        '##.general',
        '! <<< !#include general.txt',
        '||b.example^',
      ].join('\n'),
    );
    expect(result.includes).toEqual(['https://example.org/assets/filters/general.txt']);
  });

  it('не скачивает файлы из ложных ветвей !#if', async () => {
    const fetchText = fetcherFrom({});
    const result = await expandIncludes(
      '!#if env_mobile\n!#include filters-mobile.txt\n!#endif',
      LIST_URL,
      fetchText,
    );
    expect(fetchText).not.toHaveBeenCalled();
    expect(result.includes).toEqual([]);
    expect(result.text).toContain('! !#include filters-mobile.txt — не скачан');
  });

  it('разворачивает вложенные включения и ограничивает глубину', async () => {
    const base = 'https://example.org/assets/filters/';
    const nested = fetcherFrom({
      [`${base}a.txt`]: '!#include b.txt',
      [`${base}b.txt`]: '||b.example^',
    });
    const result = await expandIncludes('!#include a.txt', LIST_URL, nested);
    expect(result.includes).toEqual([`${base}a.txt`, `${base}b.txt`]);
    expect(result.text).toContain('||b.example^');

    const tooDeep = fetcherFrom({
      [`${base}a.txt`]: '!#include b.txt',
      [`${base}b.txt`]: '!#include c.txt',
      [`${base}c.txt`]: '||c.example^',
    });
    await expect(expandIncludes('!#include a.txt', LIST_URL, tooDeep)).rejects.toThrow(
      /вложенность/,
    );
  });

  it('падает на включении файла вне каталога списка', async () => {
    await expect(
      expandIncludes('!#include ../other.txt', LIST_URL, fetcherFrom({})),
    ).rejects.toThrow(/только файлы из каталога списка/);
  });
});

describe('заголовок списка', () => {
  const body = Array.from({ length: 200 }, (_, i) => `||ad${i}.example^`).join('\n');

  it('принимает заголовки ABP, uBO и AdGuard', () => {
    expect(listTextProblem(`[Adblock Plus 2.0]\n! Title: EasyList\n${body}`)).toBeNull();
    expect(listTextProblem(`! Title: uBlock filters\n${body}`)).toBeNull();
    expect(listTextProblem(`! Checksum: abc\n! Title: AdGuard Russian filter\n${body}`)).toBeNull();
    expect(listTextProblem(`\n\n! Title: С пустыми строками в начале\n${body}`)).toBeNull();
  });

  it('отклоняет HTML, файл без заголовка и слишком короткий файл', () => {
    expect(listTextProblem(`<!DOCTYPE html><html>! Title: x\n${body}`)).toMatch(/HTML/);
    expect(listTextProblem(body)).toMatch(/Title/);
    expect(listTextProblem('! Title: x\n||a.example^')).toMatch(/мало строк/);
  });

  it('читает TimeUpdated у AdGuard', () => {
    const header = parseListHeader('! Checksum: x\n! TimeUpdated: 2026-09-29T10:00:00+00:00\n!\n');
    expect(header.get('timeupdated')).toBe('2026-09-29T10:00:00+00:00');
  });
});
