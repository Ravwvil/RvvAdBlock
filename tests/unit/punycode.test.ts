import { describe, expect, it } from 'vitest';
import { decodePunycodeLabel, toUnicodeHostname } from '../../src/shared/punycode.ts';
import { toAsciiHostname } from '../../src/shared/domain.ts';

describe('toUnicodeHostname', () => {
  it.each([
    ['xn--e1afmkfd.xn--p1ai', 'пример.рф'],
    ['www.xn--80aanufhx.xn--p1ai', 'www.реклама.рф'],
    ['xn--mnchen-3ya.de', 'münchen.de'],
    ['xn--bcher-kva.example', 'bücher.example'],
    ['example.com', 'example.com'],
  ])('%s → %s', (ascii, unicode) => {
    expect(toUnicodeHostname(ascii)).toBe(unicode);
  });

  it('обратно совместим с toAsciiHostname', () => {
    for (const host of ['пример.рф', 'почта.москва', 'ñandú.es', '例え.jp']) {
      const ascii = toAsciiHostname(host);
      expect(ascii).not.toBeNull();
      expect(toUnicodeHostname(ascii!)).toBe(host);
    }
  });

  it('некорректные метки оставляет как есть', () => {
    expect(toUnicodeHostname('xn--!!!.com')).toBe('xn--!!!.com');
    expect(decodePunycodeLabel('zzzzzzzzzzzzzzzzzzzzzzzzzz')).toBeNull();
  });
});
