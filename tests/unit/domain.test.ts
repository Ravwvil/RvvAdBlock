import { describe, expect, it } from 'vitest';
import {
  hostnameChain,
  isIPv4,
  isSameOrSubdomain,
  isValidHostname,
  toAsciiHostname,
} from '../../src/shared/domain.ts';

describe('toAsciiHostname', () => {
  it.each([
    ['Example.COM', 'example.com'],
    ['example.com.', 'example.com'],
    ['  ads.example.com ', 'ads.example.com'],
    ['реклама.рф', 'xn--80aanufhx.xn--p1ai'],
    ['xn--80aanufhx.xn--p1ai', 'xn--80aanufhx.xn--p1ai'],
    ['1.2.3.4', '1.2.3.4'],
    ['under_score.example.com', 'under_score.example.com'],
  ])('%s → %s', (input, expected) => {
    expect(toAsciiHostname(input)).toBe(expected);
  });

  it.each([
    '',
    'com',
    'exa mple.com',
    'example.com/path',
    'example.com:8080',
    'user@example.com',
    '*.example.com',
    '-bad.com',
    'bad-.com',
    `${'a'.repeat(64)}.com`,
    '[::1]',
  ])('отклоняет «%s»', (input) => {
    expect(toAsciiHostname(input)).toBeNull();
  });

  it('домен из одной метки — только по явному разрешению', () => {
    expect(toAsciiHostname('ru')).toBeNull();
    expect(toAsciiHostname('ru', { allowSingleLabel: true })).toBe('ru');
  });
});

describe('isValidHostname / isIPv4', () => {
  it('проверяет длину всего имени', () => {
    const long = Array.from({ length: 5 }, () => 'a'.repeat(60)).join('.');
    expect(isValidHostname(long)).toBe(false);
  });

  it('распознаёт IPv4', () => {
    expect(isIPv4('192.168.0.1')).toBe(true);
    expect(isIPv4('256.1.1.1')).toBe(false);
    expect(isIPv4('example.com')).toBe(false);
  });
});

describe('hostnameChain', () => {
  it('возвращает хост и все родительские домены', () => {
    expect(hostnameChain('a.b.example.com')).toEqual([
      'a.b.example.com',
      'b.example.com',
      'example.com',
      'com',
    ]);
    expect(hostnameChain('localhost')).toEqual(['localhost']);
  });
});

describe('isSameOrSubdomain', () => {
  it('совпадение и поддомены, но не «похожие» домены', () => {
    expect(isSameOrSubdomain('example.com', 'example.com')).toBe(true);
    expect(isSameOrSubdomain('www.example.com', 'example.com')).toBe(true);
    expect(isSameOrSubdomain('notexample.com', 'example.com')).toBe(false);
  });
});
