import { describe, expect, it } from 'vitest';
import { parseCosmeticFilter, type CosmeticFilter } from '../../../src/converter/cosmetic.ts';
import { adguardPathPattern } from '../../../src/converter/filter-domains.ts';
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
      kind: 'hide',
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
      kind: 'hide',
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
      kind: 'hide',
    });
  });

  it('общее исключение без доменов', () => {
    expect(parsed('#@#.ad-banner')).toMatchObject({ exception: true, include: [] });
  });
});

describe('пропуск неподдерживаемого', () => {
  it.each([
    ['example.com#$#abort-on-property-read ads', 'snippet'],
    ['example.com#?#div:-abp-properties(width: 300px)', 'procedural-unsupported'],
    ['##div:has-text(Реклама)', 'generic-procedural'],
    ['example.com#%#window.ads = false;', 'scriptlet'],
    ['example.com##+js(set-constant, ads, false)', 'scriptlet'],
    ['example.com#@#+js(set-constant, ads, false)', 'scriptlet'],
    ['example.com$$script[data-ad]', 'html-filter'],
    ['example.com##^script:has-text(ads)', 'html-filter'],
    ['example.com##div:foo-bar', 'unsupported-pseudo'],
    ['example.com##div::-webkit-scrollbar', 'unsupported-pseudo'],
    ['example.com##div:has(::before)', 'unsupported-pseudo'],
    ['example.com##div[', 'invalid-selector'],
    // Опечатка из списка: имя тега после псевдокласса — Chrome такой селектор не принимает.
    ['example.com#?#div.a:has(> p)s', 'invalid-selector'],
    ['example.com##.nav {background: url(x.png)}', 'style-invalid'],
    ['example.com##.a /* comment */', 'unsafe-selector'],
    ['example.com##.a}body{display:none', 'unsafe-selector'],
    ['[$app=org.example.app]example.com##.ad', 'adguard-modifier'],
    ['[$url=||example.com/page]##.ad', 'adguard-modifier'],
    // Домены задаются либо слева от «##», либо модификатором — не обоими способами.
    ['[$domain=example.org]example.com##.ad', 'adguard-modifier'],
    ['[$path=/page]example.com#@#.ad', 'adguard-modifier'],
    ['[$path=/(/]example.com##.ad', 'adguard-modifier'],
    ['[$path=/page]##.ad', 'generic-procedural'],
    ['[$path=/page', 'adguard-modifier'],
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

  it('косметика с путём вместо домена пропускается, а не уходит в сетевые правила', () => {
    expect(reason('example.de/community/#@#img')).toBe('domain-syntax');
    expect(reason('/ads/#foo##bar')).toBe('domain-syntax');
    // Выражение не закрыто или не разбирается.
    expect(reason('/^www\\.example##.banner')).toBe('domain-syntax');
    expect(reason('/exa(mple/##.banner')).toBe('domain-syntax');
  });
});

describe('выражение вместо домена', () => {
  it('uBO: /выражение/##селектор — ключ как в списке', () => {
    expect(parsed('/^www\\.example[a-z0-9-]+\\.xyz$/##.banner')).toEqual({
      exception: false,
      include: ['/^www\\.example[a-z0-9-]+\\.xyz$/'],
      exclude: [],
      selector: '.banner',
      kind: 'hide',
    });
  });

  it('запятая и косая черта внутри выражения его не разрывают', () => {
    expect(parsed('a.com,/site\\d{1,2}\\.[a-z]{3,7}/,~/^m\\./##.ad')).toMatchObject({
      include: ['/site\\d{1,2}\\.[a-z]{3,7}/', 'a.com'],
      exclude: ['/^m\\./'],
    });
    expect(parsed('/^a[/,]b$/##.ad').include).toEqual(['/^a[/,]b$/']);
  });

  it('исключение и процедурный фильтр', () => {
    expect(parsed('/apl.*\\.me/#@#.ad')).toMatchObject({
      exception: true,
      include: ['/apl.*\\.me/'],
    });
    expect(parsed('/apl.*\\.me/##[onclick="adr();"]:upward(3)').kind).toBe('procedural');
  });

  it('AdGuard: [$domain=/выражение/], «|» и скобки внутри выражения', () => {
    expect(parsed('[$domain=/^example\\d+\\.com/]##.ad').include).toEqual(['/^example\\d+\\.com/']);
    expect(parsed('[$domain=/hd(reska|rezka)/|b.com]##.ad').include).toEqual([
      '/hd(reska|rezka)/',
      'b.com',
    ]);
    expect(parsed('[$domain=/mi?x\\d{0,2}\\.(net|com)/,path=/embed]##.ad')).toMatchObject({
      include: ['/mi?x\\d{0,2}\\.(net|com)/'],
      kind: 'procedural',
    });
    // Скобки класса символов AdGuard не экранирует: блок кончается последней «]».
    expect(parsed('[$domain=/^www\\.x[a-z0-9-]+\\.xyz$/]##.ad').include).toEqual([
      '/^www\\.x[a-z0-9-]+\\.xyz$/',
    ]);
  });
});

describe('модификаторы AdGuard [$path=…] и [$domain=…]', () => {
  /** Проверяет шаблон пути так же, как content script: «/re/i» по pathname + search. */
  function pathMatches(pattern: string, path: string): boolean {
    const result = adguardPathPattern(pattern);
    if (typeof result !== 'string') throw new Error(`Шаблон «${pattern}» не принят`);
    const m = /^\/(.+)\/([a-z]*)$/.exec(result);
    return new RegExp(m?.[1] ?? '', m?.[2] ?? '').test(path);
  }

  // Примеры из документации AdGuard (раздел «$path» для некосметических… правил).
  it.each([
    ['page.html', '/page.html', true],
    ['page.html', '/page.html?query', true],
    ['page.html', '/sub/page.html', true],
    ['page.html', '/another_page.html', true],
    ['/page.html', '/sub/page.html', true],
    ['/page.html', '/another_page.html', false],
    ['|/page.html', '/page.html?query', true],
    ['|/page.html', '/sub/page.html', false],
    ['/page.html|', '/sub/page.html', true],
    ['/page.html|', '/page.html?query', false],
    ['/page*.html', '/page1.html', true],
    ['/page*.html', '/pages/x.htm', false],
    // Без значения — только главная страница.
    ['', '/', true],
    ['', '/page.html', false],
    // «/…/» — регулярное выражение; регистр не учитывается.
    ['/\\/(sub1|sub2)\\/page\\.html/', '/sub2/page.html', true],
    ['/\\/(sub1|sub2)\\/page\\.html/', '/sub3/page.html', false],
    ['/^\\/$|\\/\\?/', '/?utm=1', true],
    ['/Search', '/search?text=a', true],
    // «.» и «?» в обычном шаблоне — буквальные символы.
    ['/a.b?c', '/a.b?c', true],
    ['/a.b?c', '/aXb?c', false],
  ])('шаблон «%s» и путь %s → %s', (pattern, path, expected) => {
    expect(pathMatches(pattern, path)).toBe(expected);
  });

  it('обычное скрытие с $path — процедурный фильтр с проверкой пути', () => {
    expect(parsed('[$path=/search]ya.ru,yandex.*##.AdvMedia')).toEqual({
      exception: false,
      include: ['ya.ru', 'yandex.*'],
      exclude: [],
      selector: '[$path=/search].AdvMedia',
      kind: 'procedural',
      procedural: {
        selector: '.AdvMedia',
        tasks: [['matches-path', '//search/i']],
        action: ['hide'],
      },
    });
  });

  it('стиль и процедурный фильтр с $path', () => {
    expect(parsed('[$path=/games]yandex.*#$#.game-root { width: 100% }').procedural).toEqual({
      selector: '.game-root',
      tasks: [['matches-path', '//games/i']],
      action: ['style', 'width:100%!important'],
    });
    expect(parsed('[$path=/maps]yandex.*#?#.card:contains(Реклама)').procedural).toEqual({
      selector: '.card',
      tasks: [
        ['matches-path', '//maps/i'],
        ['has-text', 'Реклама'],
      ],
      action: ['hide'],
    });
  });

  it('один селектор с разными путями — разные ключи', () => {
    const a = parsed('[$path=/a/]example.com##.ad');
    const b = parsed('[$path=/b/]example.com##.ad');
    expect(a.selector).not.toBe(b.selector);
  });

  it('в значении экранируются «\\,», «\\[», «\\]» и «\\\\»', () => {
    expect(
      parsed('[$path=/\\\\/(movies|shows)\\\\/play\\\\/\\[a-z\\]{1\\,3}/]example.com##.ad')
        .procedural?.tasks,
    ).toEqual([['matches-path', '/\\/(movies|shows)\\/play\\/[a-z]{1,3}/i']]);
  });

  it('$domain задаёт домены вместо левой части правила', () => {
    expect(parsed('[$domain=example.com|~sub.example.com]##.ad')).toEqual({
      exception: false,
      include: ['example.com'],
      exclude: ['sub.example.com'],
      selector: '.ad',
      kind: 'hide',
    });
    expect(parsed('[$domain=example.com,path=/page.html]##.word')).toMatchObject({
      include: ['example.com'],
      kind: 'procedural',
    });
  });
});
