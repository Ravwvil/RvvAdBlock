import { describe, expect, it } from 'vitest';
import { parseAllowlistInput } from '../../src/shared/allowlist.ts';
import { findAllowlistEntry } from '../../src/shared/site-scope.ts';

describe('parseAllowlistInput', () => {
  it.each([
    ['example.com', 'example.com'],
    ['  Example.COM  ', 'example.com'],
    ['www.example.com', 'example.com'],
    ['sub.example.com', 'sub.example.com'],
    ['пример.рф', 'xn--e1afmkfd.xn--p1ai'],
    ['https://www.example.com/some/page?x=1#top', 'example.com'],
    ['http://example.com:8080/', 'example.com'],
    ['http://пример.рф/', 'xn--e1afmkfd.xn--p1ai'],
    ['192.168.1.10', '192.168.1.10'],
    ['0177.0.0.1', '127.0.0.1'],
    // Домен из одной метки и IPv6 — локальные серверы разработчика.
    ['localhost', 'localhost'],
    ['http://localhost:5173/app', 'localhost'],
    ['http://[::1]:3000/', '[::1]'],
    ['[::1]', '[::1]'],
  ])('«%s» → %s', (input, host) => {
    expect(parseAllowlistInput(input)).toEqual({ ok: true, host });
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['*.example.com', 'wildcard'],
    ['ftp://example.com/', 'scheme'],
    ['chrome://extensions', 'scheme'],
    ['example.com:8080', 'port'],
    ['example.com/path', 'path'],
    ['example.com?q', 'path'],
    ['exa mple.com', 'invalid'],
    ['a b', 'invalid'],
    ['1', 'invalid'],
    ['-bad-.com', 'invalid'],
  ])('«%s» → ошибка %s', (input, error) => {
    expect(parseAllowlistInput(input)).toEqual({ ok: false, error });
  });
});

describe('findAllowlistEntry', () => {
  const allowlist = ['example.com', 'shop.other.org'];

  it('находит запись для самого домена и его поддоменов', () => {
    expect(findAllowlistEntry('example.com', allowlist)).toBe('example.com');
    expect(findAllowlistEntry('a.b.example.com', allowlist)).toBe('example.com');
    expect(findAllowlistEntry('shop.other.org', allowlist)).toBe('shop.other.org');
  });

  it('не срабатывает на похожие и родительские домены', () => {
    expect(findAllowlistEntry('notexample.com', allowlist)).toBeNull();
    expect(findAllowlistEntry('other.org', allowlist)).toBeNull();
  });

  it('возвращает самую специфичную запись', () => {
    expect(findAllowlistEntry('a.example.com', ['example.com', 'a.example.com'])).toBe(
      'a.example.com',
    );
  });
});
