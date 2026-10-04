import { describe, expect, it } from 'vitest';
import { convertNetworkFilter, type NetworkConversion } from '../../../src/converter/network.ts';
import { buildPopupList, urlFilterToRegex } from '../../../src/converter/popup.ts';
import { isSkip } from '../../../src/converter/reasons.ts';
import { TEST_PSL } from '../helpers/psl.ts';
import {
  matchPopup,
  MAX_POPUP_URL_LENGTH,
  preparePopupList,
  type PopupList,
  type PopupRule,
} from '../../../src/shared/popups.ts';

function convert(line: string): NetworkConversion {
  const result = convertNetworkFilter(line, { verifyRegex: () => null });
  if (isSkip(result)) throw new Error(`Ожидалась конвертация «${line}», пропуск ${result.skip}`);
  return result;
}

const rule = (line: string): PopupRule => {
  const { popups } = convert(line);
  expect(popups).toHaveLength(1);
  return popups[0]!.rule;
};

describe('urlFilterToRegex', () => {
  const matches = (urlFilter: string, url: string): boolean =>
    new RegExp(urlFilterToRegex(urlFilter), 'i').test(url);

  it.each([
    // [шаблон, адрес, совпадает ли]
    ['||ads.example^', 'https://ads.example/', true],
    ['||ads.example^', 'http://sub.ads.example:8080/x', true],
    ['||ads.example^', 'https://ads.example', true],
    ['||ads.example^', 'https://badads.example/', false],
    ['||ads.example^', 'https://ads.example.org/', false],
    ['||ads.example^', 'https://site.com/?u=https://ads.example/', false],
    ['||ads.example', 'https://ads.example.org/', true],
    ['||158.247.208.', 'http://158.247.208.14/x', true],
    ['||ads.', 'https://x.ads.net/', true],
    ['||example.com/links/', 'https://www.example.com/links/1', true],
    ['||example.com/links/', 'https://example.com/other/links/', false],
    ['||example.com^*offer', 'https://example.com/a/offer?x', true],
    ['/click.php?', 'https://a.b/click.php?id=1', true],
    ['/click.php?', 'https://a.b/clickXphp?id=1', false],
    ['?partner=', 'https://a.b/?partner=1', true],
    ['^utm_source=aff^', 'https://a.b/?utm_source=aff&x=1', true],
    ['^utm_source=aff^', 'https://a.b/?utm_source=aff', true],
    ['^utm_source=aff^', 'https://a.b/?utm_source=affiliate', false],
    ['|http://*cp.block=true', 'http://a.b/?cp.block=true', true],
    ['|http://*cp.block=true', 'https://a.b/?u=http://x/cp.block=true', false],
    ['.shop/tb/#', 'https://x.shop/tb/#frag', true],
    ['.click/?token=*&s=|', 'https://x.click/?token=1&s=', true],
    ['.click/?token=*&s=|', 'https://x.click/?token=1&s=2', false],
    ['*ads*', 'https://x/ads/1', true],
    ['a+b(c)[d]{e}$', 'https://x/a+b(c)[d]{e}$', true],
  ])('%s и %s → %s', (urlFilter, url, expected) => {
    expect(matches(urlFilter, url)).toBe(expected);
  });
});

describe('конвертация $popup', () => {
  it('||host^$popup — только запись таблицы, без правил DNR', () => {
    const result = convert('||ad.example^$popup');
    expect(result.rules).toEqual([]);
    expect(result.popups).toEqual([{ exception: false, rule: { h: 'ad.example' } }]);
  });

  it('шаблон с путём становится регулярным выражением', () => {
    expect(rule('||example.com/links/$popup')).toEqual({
      re: urlFilterToRegex('||example.com/links/'),
    });
    expect(rule('/earn.php?z=$popup,match-case')).toEqual({
      re: urlFilterToRegex('/earn.php?z='),
      cs: true,
    });
  });

  it('$third-party, $domain (с entity и исключениями) и $to попадают в запись', () => {
    expect(rule('||ad.example^$popup,third-party')).toEqual({ h: 'ad.example', p: 1 });
    expect(rule('||help.example^$popup,~third-party')).toEqual({ h: 'help.example', p: -1 });
    expect(rule('*$popup,3p,domain=b.com|a.com|vipbox.*|~sub.a.com|~kino.*')).toEqual({
      p: 1,
      d: ['a.com', 'b.com', 'vipbox.*'],
      nd: ['sub.a.com', 'kino.*'],
    });
    expect(rule('/x$popup,to=cyou|~good.cyou,denyallow=cdn.com|site.*')).toEqual({
      re: urlFilterToRegex('/x'),
      t: ['cyou'],
      nt: ['good.cyou', 'cdn.com', 'site.*'],
    });
  });

  it('регулярное выражение с lookahead годится для окон, хотя для DNR — нет', () => {
    const line = String.raw`/^https:\/\/[a-z]+\.cyou\/i(?=[a-z]*[0-9A-Z])[0-9A-Za-z]{10}\?$/$popup,3p,match-case`;
    expect(rule(line)).toEqual({
      re: String.raw`^https:\/\/[a-z]+\.cyou\/i(?=[a-z]*[0-9A-Z])[0-9A-Za-z]{10}\?$`,
      cs: true,
      p: 1,
    });
    // С типами запросов: правило DNR не получается, запись таблицы остаётся.
    const mixed = convert(String.raw`/^https?:\/\/a(?=b)/$doc,frame,popup`);
    expect(mixed.rules).toEqual([]);
    expect(mixed.popups).toHaveLength(1);
  });

  it('$popup вместе с типами запросов даёт и запись таблицы, и правила DNR', () => {
    const doc = convert('||ad.example^$popup,doc');
    expect(doc.popups).toEqual([{ exception: false, rule: { h: 'ad.example' } }]);
    expect(doc.rules.map((r) => r.rule)).toEqual([
      {
        priority: 1,
        action: { type: 'block' },
        condition: { urlFilter: '||ad.example^', resourceTypes: ['main_frame'] },
      },
    ]);

    const frame = convert('/earn.php?z=$popup,subdocument');
    expect(frame.popups).toHaveLength(1);
    expect(frame.rules[0]!.rule.condition).toEqual({
      urlFilter: '/earn.php?z=',
      resourceTypes: ['sub_frame'],
    });
  });

  it('$all — это все типы запросов и всплывающие окна', () => {
    const result = convert('||ad.example^$all');
    expect(result.popups).toEqual([{ exception: false, rule: { h: 'ad.example' } }]);
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]!.rule.condition.resourceTypes).toContain('main_frame');
  });

  it('исключения: @@…$popup — запись-исключение; с типами — ещё и allow', () => {
    const plain = convert('@@||accounts.example^$popup');
    expect(plain.rules).toEqual([]);
    expect(plain.popups).toEqual([{ exception: true, rule: { h: 'accounts.example' } }]);

    const mixed = convert('@@||adfox.example^$image,popup,script,domain=mts.example');
    expect(mixed.popups).toEqual([
      { exception: true, rule: { h: 'adfox.example', d: ['mts.example'] } },
    ]);
    expect(mixed.rules.map((r) => r.rule.action.type)).toEqual(['allow']);
    expect(mixed.rules[0]!.rule.condition.resourceTypes).toEqual(['image', 'script']);
  });

  it('entity в $domain не мешает записи таблицы, даже когда правило DNR невозможно', () => {
    const result = convert('||ad.example^$popup,script,domain=~vipbox.*');
    expect(result.rules).toEqual([]);
    expect(result.popups).toEqual([
      { exception: false, rule: { h: 'ad.example', nd: ['vipbox.*'] } },
    ]);
  });

  it('IDN в шаблоне хоста переводится в punycode', () => {
    expect(rule('||реклама.рф^$popup')).toEqual({ h: 'xn--80aanufhx.xn--p1ai' });
  });
});

describe('buildPopupList', () => {
  const filters = (lines: readonly string[]) => lines.flatMap((line) => [...convert(line).popups]);

  it('делит фильтры на хосты, фильтры с условиями и исключения; убирает лишнее', () => {
    const list = buildPopupList(
      filters([
        '||b.example^$popup',
        '||a.example^$popup',
        '||a.example^$popup',
        '||sub.a.example^$popup',
        '||a.example^$popup,third-party',
        '||deep.sub.a.example^$popup,domain=x.com',
        '||c.example^$popup,third-party',
        '||c.example^$popup,third-party',
        '/path$popup',
        '@@||ok.example^$popup',
        '@@||ok.example^$popup',
      ]),
    );
    expect(list).toEqual({
      hosts: ['a.example', 'b.example'],
      rules: [{ h: 'c.example', p: 1 }, { re: urlFilterToRegex('/path') }],
      exceptions: [{ h: 'ok.example' }],
    });
  });
});

describe('matchPopup', () => {
  const prepare = (...lists: Partial<PopupList>[]) =>
    lists.map((list) => preparePopupList({ hosts: [], rules: [], exceptions: [], ...list }));
  const from = (sourceHost: string, url: string) => ({
    url,
    host: new URL(url).hostname,
    sourceHost,
  });

  it('хост из набора: сам хост и поддомены', () => {
    const lists = prepare({ hosts: ['ad.example'] });
    expect(matchPopup(lists, from('site.com', 'https://ad.example/x'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('site.com', 'https://go.ad.example/x'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('site.com', 'https://notad.example/x'), TEST_PSL)).toBe(false);
    expect(matchPopup(lists, from('site.com', 'https://example/x'), TEST_PSL)).toBe(false);
  });

  it('регулярное выражение: без учёта регистра, если не задано иначе', () => {
    const lists = prepare({ rules: [{ re: '\\/Click\\?' }, { re: '\\/Exact\\?', cs: true }] });
    expect(matchPopup(lists, from('site.com', 'https://x.example/click?1'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('site.com', 'https://x.example/exact?1'), TEST_PSL)).toBe(false);
    expect(matchPopup(lists, from('site.com', 'https://x.example/Exact?1'), TEST_PSL)).toBe(true);
  });

  it('$third-party и $~third-party — по сайту, а не по хосту', () => {
    const lists = prepare({
      rules: [
        { h: 'ad.example', p: 1 },
        { h: 'help.site.com', p: -1 },
      ],
    });
    expect(matchPopup(lists, from('site.com', 'https://ad.example/'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('www.ad.example', 'https://cdn.ad.example/'), TEST_PSL)).toBe(
      false,
    );
    expect(matchPopup(lists, from('www.site.com', 'https://help.site.com/'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('other.org', 'https://help.site.com/'), TEST_PSL)).toBe(false);
    // Национальная зона с общим вторым уровнем: разные сайты.
    const uk = prepare({ rules: [{ h: 'ad.co.uk', p: 1 }] });
    expect(matchPopup(uk, from('shop.co.uk', 'https://ad.co.uk/'), TEST_PSL)).toBe(true);
  });

  it('$domain=: хост источника, его родительские домены и entity; исключённые домены', () => {
    const lists = prepare({
      rules: [{ p: 1, d: ['video.example', 'vipbox.*'], nd: ['ok.video.example'] }],
    });
    expect(matchPopup(lists, from('video.example', 'https://any.org/'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('cdn.video.example', 'https://any.org/'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('www.vipbox.tv', 'https://any.org/'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('ok.video.example', 'https://any.org/'), TEST_PSL)).toBe(false);
    expect(matchPopup(lists, from('other.example', 'https://any.org/'), TEST_PSL)).toBe(false);
    // Свой адрес под $third-party не подходит.
    expect(matchPopup(lists, from('video.example', 'https://video.example/next'), TEST_PSL)).toBe(
      false,
    );
  });

  it('$to= и исключённые адресаты', () => {
    const lists = prepare({
      rules: [{ re: '\\/i\\/', t: ['cyou', 'promo.*'], nt: ['good.cyou'] }],
    });
    expect(matchPopup(lists, from('site.com', 'https://x.cyou/i/1'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('site.com', 'https://promo.net/i/1'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('site.com', 'https://good.cyou/i/1'), TEST_PSL)).toBe(false);
    expect(matchPopup(lists, from('site.com', 'https://x.com/i/1'), TEST_PSL)).toBe(false);
  });

  it('исключение из любого списка отменяет фильтр любого списка', () => {
    const lists = prepare(
      { hosts: ['ad.example'] },
      { exceptions: [{ re: urlFilterToRegex('||ad.example/login'), d: ['site.com'] }] },
    );
    expect(matchPopup(lists, from('site.com', 'https://ad.example/login'), TEST_PSL)).toBe(false);
    expect(matchPopup(lists, from('other.org', 'https://ad.example/login'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('site.com', 'https://ad.example/offer'), TEST_PSL)).toBe(true);
  });

  it('entity в $domain= и $to=: сам сайт на любом публичном суффиксе, но не чужой поддомен', () => {
    const lists = prepare({ rules: [{ p: 1, d: ['vipbox.*'] }] });
    expect(matchPopup(lists, from('vipbox.co.uk', 'https://any.org/'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('www.vipbox.pp.ua', 'https://any.org/'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('vipbox.company.com', 'https://any.org/'), TEST_PSL)).toBe(false);
    const to = prepare({ rules: [{ re: '\\/go', t: ['promo.*'] }] });
    expect(matchPopup(to, from('site.com', 'https://promo.net/go'), TEST_PSL)).toBe(true);
    expect(matchPopup(to, from('site.com', 'https://promo.pages.dev/go'), TEST_PSL)).toBe(true);
    expect(matchPopup(to, from('site.com', 'https://promo.company.net/go'), TEST_PSL)).toBe(false);
    // Исключения — по тем же правилам.
    const excepted = prepare({ hosts: ['ad.example'], exceptions: [{ d: ['pepper.*'] }] });
    expect(matchPopup(excepted, from('www.pepper.pl', 'https://ad.example/'), TEST_PSL)).toBe(
      false,
    );
    expect(matchPopup(excepted, from('pepper.pp.ua', 'https://ad.example/'), TEST_PSL)).toBe(false);
    expect(matchPopup(excepted, from('pepper.shop.org', 'https://ad.example/'), TEST_PSL)).toBe(
      true,
    );
  });

  it('«свой/чужой сайт» — по списку публичных суффиксов', () => {
    const lists = prepare({ rules: [{ re: '\\/go', p: 1 }] });
    // Два разных сайта на общем частном суффиксе — чужие друг другу.
    expect(matchPopup(lists, from('a.github.io', 'https://b.github.io/go'), TEST_PSL)).toBe(true);
    expect(matchPopup(lists, from('a.pp.ua', 'https://b.pp.ua/go'), TEST_PSL)).toBe(true);
    // Поддомены одного сайта — свои.
    expect(matchPopup(lists, from('x.a.github.io', 'https://y.a.github.io/go'), TEST_PSL)).toBe(
      false,
    );
    expect(matchPopup(lists, from('www.shop.co.uk', 'https://cdn.shop.co.uk/go'), TEST_PSL)).toBe(
      false,
    );
  });

  it('слишком длинный адрес сверяется только по хостам, без регулярных выражений', () => {
    const lists = prepare({ hosts: ['ad.example'], rules: [{ re: '\\/click\\?' }] });
    const tail = 'x'.repeat(MAX_POPUP_URL_LENGTH);
    expect(matchPopup(lists, from('site.com', `https://x.example/click?${tail}`), TEST_PSL)).toBe(
      false,
    );
    expect(matchPopup(lists, from('site.com', 'https://x.example/click?short'), TEST_PSL)).toBe(
      true,
    );
    expect(matchPopup(lists, from('site.com', `https://ad.example/?${tail}`), TEST_PSL)).toBe(true);
  });

  it('некомпилируемое выражение из файла не ломает проверку', () => {
    const lists = prepare({ rules: [{ re: '(' }], hosts: ['ad.example'] });
    expect(matchPopup(lists, from('site.com', 'https://x.example/'), TEST_PSL)).toBe(false);
    expect(matchPopup(lists, from('site.com', 'https://ad.example/'), TEST_PSL)).toBe(true);
  });
});
