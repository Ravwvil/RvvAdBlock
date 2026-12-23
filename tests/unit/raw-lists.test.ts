import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseListHeader, readRawList } from '../../scripts/lib/raw-lists.ts';
import { sha256 } from '../../scripts/lib/vendor.ts';

describe('исходники списков', () => {
  it('собственный список не зависит от времени сборки', () => {
    expect(readRawList('', 'rvvadblock').meta.downloadedAt).toBeNull();
  });

  it('сверяет содержимое, даже когда размер совпал', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rvv-raw-'));
    try {
      const file = join(dir, 'easylist.txt');
      const bytes = Buffer.from('original\r\n');
      writeFileSync(file, bytes);
      writeFileSync(
        join(dir, 'easylist.meta.json'),
        JSON.stringify({
          id: 'easylist',
          bytes: bytes.length,
          sha256: sha256(bytes),
        }),
      );
      expect(readRawList(dir, 'easylist').text).toBe('original\r\n');
      writeFileSync(file, 'modified\r\n');
      expect(() => readRawList(dir, 'easylist')).toThrow('easylist.meta.json');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parseListHeader', () => {
  it('читает поля заголовка до первого фильтра', () => {
    const header = parseListHeader(
      [
        '[Adblock Plus 2.0]',
        '! Version: 202609231907',
        '! Title: EasyList',
        '! Last modified: 23 Sep 2026 19:07 UTC',
        '||ads.example.com^',
        '! Version: ignored',
      ].join('\n'),
    );
    expect(header.get('version')).toBe('202609231907');
    expect(header.get('title')).toBe('EasyList');
    expect(header.get('last modified')).toBe('23 Sep 2026 19:07 UTC');
  });
});
