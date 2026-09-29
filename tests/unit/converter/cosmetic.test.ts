import { describe, expect, it } from 'vitest';
import { parseCosmeticFilter, type CosmeticFilter } from '../../../src/converter/cosmetic.ts';
import { isSkip } from '../../../src/converter/reasons.ts';

function parsed(line: string): CosmeticFilter {
  const result = parseCosmeticFilter(line);
  if (result === null || isSkip(result)) {
    throw new Error(`Ожидался косметический фильтр «${line}», получено ${JSON.stringify(result)}`);
  }
  return result;
}

function reason(line: string): string {
  const result = parseCosmeticFilter(line);
  if (!isSkip(result)) throw new Error(`Ожидался пропуск «${line}»`);
  return result.skip;
}

describe('##selector', () => {
  it('общий (generic) фильтр', () => {
    expect(parsed('##.ad-banner')).toEqual({
      exception: false,
      include: [],
      exclude: [],
      selector: '.ad-banner',
    });
  });

  it('селектор по id', () => {
    expect(parsed('###ad').selector).toBe('#ad');
  });

  it('привязанный к доменам, с исключёнными поддоменами', () => {
    expect(parsed('b.com,a.com,~sub.a.com##div[id^="ad-"]')).toEqual({
      exception: false,
      include: ['a.com', 'b.com'],
      exclude: ['sub.a.com'],
      selector: 'div[id^="ad-"]',
    });
  });

  it('только исключённые домены — общий фильтр с исключениями', () => {
    expect(parsed('~a.com##.ad')).toMatchObject({ include: [], exclude: ['a.com'] });
  });

  it('IDN-домены → punycode, entity-домены → «name.*»', () => {
    expect(parsed('пример.рф,google.*##.ad').include).toEqual([
      'google.*',
      'xn--e1afmkfd.xn--p1ai',
    ]);
  });

  it('стандартные псевдоклассы и псевдоэлементы допускаются', () => {
    for (const selector of [
      'div:has(> a[href*="ads"])',
      'div:not(.content) > .ad',
      'li:nth-child(2n+1 of .x)',
      '.a::before',
      'aside:is(.ad, .promo)',
      'a:first-child',
    ]) {
      expect(parsed(`##${selector}`).selector).toBe(selector);
    }
  });

  it('список селекторов через запятую — один фильтр', () => {
    expect(parsed('example.com##.ad, .promo').selector).toBe('.ad, .promo');
  });
});

describe('#@# исключения', () => {
  it('исключение для домена', () => {
    expect(parsed('example.com#@#.ad-banner')).toEqual({
      exception: true,
      include: ['example.com'],
      exclude: [],
      selector: '.ad-banner',
    });
  });

  it('общее исключение без доменов', () => {
    expect(parsed('#@#.ad-banner')).toMatchObject({ exception: true, include: [] });
  });
});

describe('пропуск неподдерживаемого', () => {
  it.each([
    ['example.com#?#div:-abp-has(.ad)', 'procedural'],
    ['example.com#@?#div:-abp-has(.ad)', 'procedural'],
    ['example.com#$?#div { display: none }', 'procedural'],
    ['example.com#$#abort-on-property-read ads', 'snippet'],
    ['example.com#%#window.ads = false;', 'scriptlet'],
    ['example.com##+js(set-constant, ads, false)', 'scriptlet'],
    ['example.com#@#+js(set-constant, ads, false)', 'scriptlet'],
    ['example.com$$script[data-ad]', 'html-filter'],
    ['example.com##^script:has-text(ads)', 'html-filter'],
    ['example.com##div:has-text(Реклама)', 'procedural'],
    ['example.com##div:-abp-contains(ad)', 'procedural'],
    ['example.com##div:style(display: none)', 'procedural'],
    ['example.com##div:xpath(//div)', 'procedural'],
    ['example.com##div:upward(2)', 'procedural'],
    ['example.com##div:matches-css(display: block)', 'procedural'],
    ['example.com##div:foo-bar', 'unsupported-pseudo'],
    ['example.com##div::-webkit-scrollbar', 'unsupported-pseudo'],
    ['example.com##article:has(header:has(.sponsored))', 'unsupported-pseudo'],
    ['example.com##div:has(::before)', 'unsupported-pseudo'],
    ['example.com##div[', 'invalid-selector'],
    ['example.com##.nav {top: 0 !important}', 'css-injection'],
    ['example.com##.a /* comment */', 'unsafe-selector'],
    ['example.com##.a}body{display:none', 'unsafe-selector'],
    ['[$path=/page]example.com##.ad', 'adguard-modifier'],
  ])('%s → %s', (line, expected) => {
    expect(reason(line)).toBe(expected);
  });

  it('некорректный домен', () => {
    expect(reason('bad_domain-.com,exa%mple.com##.ad')).toBe('invalid-domain');
  });

  it('сетевые фильтры — не косметика', () => {
    expect(parseCosmeticFilter('||example.com^')).toBeNull();
    expect(parseCosmeticFilter('||example.com/#anchor')).toBeNull();
  });

  it('косметика uBO с regex-доменом или путём пропускается, а не уходит в сетевые правила', () => {
    expect(reason('/^www\\.example[a-z]+\\.xyz$/##.banner')).toBe('cosmetic-domain-syntax');
    expect(reason('example.de/community/#@#img')).toBe('cosmetic-domain-syntax');
    expect(reason('/ads/#foo##bar')).toBe('cosmetic-domain-syntax');
  });
});
