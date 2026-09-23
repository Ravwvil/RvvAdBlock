import { describe, expect, it } from 'vitest';
import { parseListHeader } from '../../scripts/lib/raw-lists.ts';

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
