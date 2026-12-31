import { describe, expect, it } from 'vitest';
import { convertNetworkFilter, type RegexVerifier } from '../../../src/converter/network.ts';
import { skip } from '../../../src/converter/reasons.ts';
import { converted as convert, skipped } from '../helpers/convert.ts';

function single(line: string) {
  const result = convert(line);
  expect(result.rules).toHaveLength(1);
  return result.rules[0]!;
}

describe('шаблоны URL', () => {
  it('||domain^ → urlFilter и кандидат на слияние', () => {
    const { rule, mergeHost } = single('||ads.example.com^');
    expect(rule).toEqual({
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: '||ads.example.com^' },
    });
    expect(mergeHost).toBe('ads.example.com');
  });

  it('|http… — якорь начала адреса сохраняется', () => {
    const { rule, mergeHost } = single('|http://example.com/ad');
    expect(rule.condition.urlFilter).toBe('|http://example.com/ad');
    expect(mergeHost).toBeNull();
  });

  it('якорь конца адреса «|» сохраняется', () => {
    expect(single('.wasm|').rule.condition.urlFilter).toBe('.wasm|');
  });

  it('^ и * передаются как есть', () => {
    const { rule, mergeHost } = single('/ads/*/banner^');
    expect(rule.condition.urlFilter).toBe('/ads/*/banner^');
    expect(mergeHost).toBeNull();
  });

  it('||* заменяется на * (DNR запрещает шаблон, начинающийся с ||*)', () => {
    expect(single('||*.example.com/ad^').rule.condition.urlFilter).toBe('*.example.com/ad^');
  });

  it('путь после ||host^ исключает слияние', () => {
    expect(single('||example.com/ad.js').mergeHost).toBeNull();
    expect(single('||example.com^*/ad.js').mergeHost).toBeNull();
  });

  it('IP-адрес не сливается в requestDomains', () => {
    expect(single('||1.2.3.4^').mergeHost).toBeNull();
  });

  it('IDN в хосте → punycode, не-ASCII в пути → percent-encoding', () => {
    const { rule, mergeHost } = single('||реклама.рф^');
    expect(rule.condition.urlFilter).toBe('||xn--80aanufhx.xn--p1ai^');
    expect(mergeHost).toBe('xn--80aanufhx.xn--p1ai');
    expect(single('||example.com/баннер.gif').rule.condition.urlFilter).toBe(
      '||example.com/%D0%B1%D0%B0%D0%BD%D0%BD%D0%B5%D1%80.gif',
    );
  });

  it('фильтр без шаблона допустим с типом ресурса или доменом', () => {
    expect(single('*$ping,third-party').rule.condition).toEqual({
      domainType: 'thirdParty',
      resourceTypes: ['ping'],
    });
    expect(single('$script,domain=example.com').rule.condition).toEqual({
      initiatorDomains: ['example.com'],
      resourceTypes: ['script'],
    });
  });
});

describe('исключения @@', () => {
  it('@@ → allow с приоритетом выше обычной блокировки', () => {
    const { rule, mergeHost } = single('@@||example.com/ads.js');
    expect(rule.action.type).toBe('allow');
    expect(rule.priority).toBe(2);
    expect(mergeHost).toBeNull();
  });

  it('@@||host^ тоже кандидат на слияние', () => {
    expect(single('@@||cdn.example.com^').mergeHost).toBe('cdn.example.com');
  });

  it('@@…$document → allowAllRequests для main_frame/sub_frame и отключение косметики', () => {
    const result = convert('@@||example.com^$document');
    expect(result.rules).toHaveLength(1);
    expect(result.rules[0]!.rule).toEqual({
      priority: 2,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: '||example.com^', resourceTypes: ['main_frame', 'sub_frame'] },
    });
    expect(result.hostExceptions).toEqual([
      { kind: 'elemhide', domains: ['example.com'], document: true },
    ]);
  });

  it('@@…$document с $domain=: исключение действует и при прямом открытии страницы', () => {
    const rules = convert('@@https://ads.example.$document,domain=example.com').rules;
    expect(rules.map((r) => [r.rule.action.type, r.rule.condition])).toEqual([
      [
        'allowAllRequests',
        {
          urlFilter: 'https://ads.example.',
          requestDomains: ['example.com'],
          resourceTypes: ['main_frame'],
        },
      ],
      [
        'allowAllRequests',
        {
          urlFilter: 'https://ads.example.',
          initiatorDomains: ['example.com'],
          resourceTypes: ['sub_frame'],
        },
      ],
    ]);
  });

  it('@@…$document,script → allowAllRequests и отдельное allow для скриптов', () => {
    const result = convert('@@||example.com^$document,script');
    expect(result.rules.map((r) => r.rule.action.type)).toEqual(['allowAllRequests', 'allow']);
    expect(result.rules[1]!.rule.condition.resourceTypes).toEqual(['script']);
  });

  it('@@…$generichide и $elemhide — только исключения косметики, без сетевых правил', () => {
    expect(convert('@@||example.com^$generichide')).toEqual({
      rules: [],
      hostExceptions: [{ kind: 'generichide', domains: ['example.com'] }],
      modifierExceptions: [],
      popups: [],
    });
    expect(convert('@@||example.com^$elemhide').hostExceptions).toEqual([
      { kind: 'elemhide', domains: ['example.com'] },
    ]);
    expect(convert('@@$generichide,domain=a.com|b.com').hostExceptions).toEqual([
      { kind: 'generichide', domains: ['a.com', 'b.com'] },
    ]);
  });

  it('$generichide и $elemhide для entity «||site.*^» — исключение по ключу «site.*»', () => {
    expect(convert('@@||upvid.*^$ghide')).toEqual({
      rules: [],
      hostExceptions: [{ kind: 'generichide', domains: ['upvid.*'] }],
      modifierExceptions: [],
      popups: [],
    });
    expect(convert('@@||www.google.*^$elemhide').hostExceptions).toEqual([
      { kind: 'elemhide', domains: ['www.google.*'] },
    ]);
    // Для $document entity в исключение косметики не попадает: остаётся сетевое правило.
    const document = convert('@@||upvid.*^$document');
    expect(document.hostExceptions).toEqual([]);
    expect(document.rules.map((r) => r.rule.action.type)).toEqual(['allowAllRequests']);
  });

  it('$generichide без выделяемого домена пропускается', () => {
    expect(skipped('@@://10.0.0.$generichide').skip).toBe('unsupported-elemhide-pattern');
    expect(skipped('@@||yandex.*/search$generichide').skip).toBe('unsupported-elemhide-pattern');
  });

  it('простой путь ограничивает косметику без создания сетевых правил', () => {
    for (const kind of ['generichide', 'elemhide']) {
      const result = convert('@@||Example.com/Shop/$' + kind);
      expect(result.rules).toEqual([]);
      expect(result.hostExceptions).toEqual([{ kind, domains: ['example.com'], path: '/shop/' }]);
    }
    for (const suffix of ['/*/a$elemhide', '/page?q=$generichide', '/page$elemhide,match-case']) {
      expect(skipped('@@||example.com' + suffix).skip).toBe('unsupported-elemhide-pattern');
    }
  });

  it('$elemhide в блокирующем фильтре пропускается', () => {
    expect(skipped('||example.com^$elemhide').skip).toBe('cosmetic-option-in-block');
  });
});

describe('модификаторы', () => {
  it('$third-party / $~third-party / $3p / $1p', () => {
    expect(single('||a.com^$third-party').rule.condition.domainType).toBe('thirdParty');
    expect(single('||a.com^$~third-party').rule.condition.domainType).toBe('firstParty');
    expect(single('||a.com^$3p').rule.condition.domainType).toBe('thirdParty');
    expect(single('||a.com^$1p').rule.condition.domainType).toBe('firstParty');
    expect(single('||a.com^$~first-party').rule.condition.domainType).toBe('thirdParty');
  });

  it('$domain= → initiatorDomains / excludedInitiatorDomains, IDN → punycode', () => {
    const { condition } = single('/ad.js$domain=b.com|a.com|~sub.a.com|пример.рф').rule;
    expect(condition.initiatorDomains).toEqual(['a.com', 'b.com', 'xn--e1afmkfd.xn--p1ai']);
    expect(condition.excludedInitiatorDomains).toEqual(['sub.a.com']);
  });

  it('entity в $to= и $denyallow=: рядом с обычными доменами отбрасывается, иначе пропуск', () => {
    // Правило сужается до обычных доменов — это безопаснее, чем потерять его целиком.
    expect(single('/ad.js$to=cdn.*|cdn.example.com').rule.condition.requestDomains).toEqual([
      'cdn.example.com',
    ]);
    // Одни entity, исключаемая entity, $denyallow: без них правило стало бы шире.
    expect(skipped('/ad.js$to=cdn.*').skip).toBe('entity-domain');
    expect(skipped('/ad.js$domain=a.com|~sub.a.*').skip).toBe('entity-domain');
    expect(skipped('*$script,3p,denyallow=cdn.*|cdn.example.com,domain=a.com').skip).toBe(
      'entity-domain',
    );
  });

  it.each([
    ['script', 'script'],
    ['image', 'image'],
    ['stylesheet', 'stylesheet'],
    ['xmlhttprequest', 'xmlhttprequest'],
    ['subdocument', 'sub_frame'],
    ['media', 'media'],
    ['font', 'font'],
    ['ping', 'ping'],
    ['websocket', 'websocket'],
    ['other', 'other'],
    ['object', 'object'],
    ['xhr', 'xmlhttprequest'],
    ['frame', 'sub_frame'],
    ['css', 'stylesheet'],
  ])('тип $%s → %s', (option, type) => {
    expect(single(`||a.com/ad$${option}`).rule.condition.resourceTypes).toEqual([type]);
  });

  it('несколько типов сортируются и не дублируются', () => {
    expect(single('/ad$script,image,script').rule.condition.resourceTypes).toEqual([
      'image',
      'script',
    ]);
  });

  it('только исключённые типы → excludedResourceTypes с main_frame', () => {
    expect(single('/ad$~script,~image').rule.condition).toEqual({
      urlFilter: '/ad',
      excludedResourceTypes: ['image', 'main_frame', 'script'],
    });
  });

  it('положительные и исключённые типы вместе → только resourceTypes', () => {
    expect(single('/ad$script,image,~image').rule.condition.resourceTypes).toEqual(['script']);
  });

  it('$important повышает приоритет блокировки и исключения', () => {
    expect(single('||a.com^$important').rule.priority).toBe(3);
    expect(single('@@||a.com^$important').rule.priority).toBe(4);
  });

  it('$match-case → isUrlFilterCaseSensitive и без слияния', () => {
    const { rule, mergeHost } = single('||a.com^$match-case');
    expect(rule.condition.isUrlFilterCaseSensitive).toBe(true);
    expect(mergeHost).toBeNull();
  });

  it('$document с $domain=: домен — адрес самой страницы, а не страницы, с которой перешли', () => {
    // Настоящий случай из uBlock filters. С initiatorDomains правило блокировало бы переход с
    // maxstream.video на любой *.php любого сайта.
    expect(single('/*.php$doc,domain=maxstream.video').rule.condition).toEqual({
      urlFilter: '/*.php',
      requestDomains: ['maxstream.video'],
      resourceTypes: ['main_frame'],
    });
    expect(single('/x$document,domain=a.com|~sub.a.com').rule.condition).toEqual({
      urlFilter: '/x',
      requestDomains: ['a.com'],
      excludedRequestDomains: ['sub.a.com'],
      resourceTypes: ['main_frame'],
    });
    // Вместе с $to= — пересечение; без общих сайтов правило не может сработать.
    expect(single('/x$doc,domain=a.com,to=sub.a.com|b.com').rule.condition.requestDomains).toEqual([
      'sub.a.com',
    ]);
    expect(skipped('/x$doc,domain=a.com,to=b.com')).toEqual({
      skip: 'invalid-option-value',
      detail: 'domain',
    });
  });

  it('$document,script с $domain=: страница и подзапросы — отдельными правилами', () => {
    const conditions = convert('/x$document,script,domain=a.com').rules.map(
      (r) => r.rule.condition,
    );
    expect(conditions).toEqual([
      { urlFilter: '/x', requestDomains: ['a.com'], resourceTypes: ['main_frame'] },
      { urlFilter: '/x', initiatorDomains: ['a.com'], resourceTypes: ['script'] },
    ]);
  });

  it('$document в блокирующем фильтре → блокировка main_frame', () => {
    const { rule, mergeHost } = single('/zcredirect?$document');
    expect(rule.condition.resourceTypes).toEqual(['main_frame']);
    expect(mergeHost).toBeNull();
  });

  it('$~document у блокирующего фильтра игнорируется', () => {
    expect(single('||a.com^$~document').rule.condition).toEqual({ urlFilter: '||a.com^' });
  });

  it('регистр имён модификаторов не важен', () => {
    expect(single('||a.com^$Third-Party,SCRIPT').rule.condition).toEqual({
      urlFilter: '||a.com^',
      domainType: 'thirdParty',
      resourceTypes: ['script'],
    });
  });
});

describe('$header — условие по заголовку ответа', () => {
  it('только имя: заголовок есть в ответе; имя — в нижнем регистре', () => {
    expect(single('||a.com/x.js$script,header=X-Ad-Node').rule).toEqual({
      priority: 1,
      action: { type: 'block' },
      condition: {
        urlFilter: '||a.com/x.js',
        resourceTypes: ['script'],
        responseHeaders: [{ header: 'x-ad-node' }],
      },
    });
  });

  it('значение — маска DNR как есть; «~» — заголовок есть, но значение другое', () => {
    expect(
      single('||a.com^$header=link:*/>;rel=preconnect').rule.condition.responseHeaders,
    ).toEqual([{ header: 'link', values: ['*/>;rel=preconnect'] }]);
    expect(single('||a.com^$header=via:~1.1 google').rule.condition.responseHeaders).toEqual([
      { header: 'via', excludedValues: ['1.1 google'] },
    ]);
  });

  it('исключение @@ и regex-адрес; с условием по заголовку правила «||host^» не сливаются с обычными', () => {
    const allow = single('@@||a.com^$header=x-ok');
    expect(allow.rule.action.type).toBe('allow');
    expect(allow.rule.condition.responseHeaders).toEqual([{ header: 'x-ok' }]);
    expect(
      single('/^https:\\/\\/[a-z]{8}\\.com\\/x\\.js$/$script,3p,match-case,header=x-77-pop').rule
        .condition,
    ).toMatchObject({ isUrlFilterCaseSensitive: true, responseHeaders: [{ header: 'x-77-pop' }] });
  });

  it.each([
    // Значение-выражение DNR не умеет.
    ['||a.com^$header=etag:/^W\\/"[0-9a-f]{32}"$/', 'unsupported-option', 'header-regex'],
    ['||a.com^$header', 'invalid-option-value', 'header'],
    ['||a.com^$header=:value', 'invalid-option-value', 'header'],
    ['||a.com^$header=via:~', 'invalid-option-value', 'header'],
    // Подменить запрос или поправить заголовки по уже полученному ответу нельзя.
    ['||a.com^$script,redirect=noopjs,header=x', 'unsupported-option', 'header'],
    ['||a.com^$removeparam=utm,header=x', 'unsupported-option', 'header'],
    ['@@||a.com^$document,header=x', 'unsupported-option', 'header'],
  ])('%s → %s:%s', (line, reason, detail) => {
    expect(skipped(line)).toEqual({ skip: reason, detail });
  });
});

describe('регулярные выражения', () => {
  const allowAll: RegexVerifier = () => null;

  it('/regex/ → regexFilter', () => {
    const { rule } = convert('/banner\\d+\\.gif/$image', { verifyRegex: allowAll }).rules[0]!;
    expect(rule.condition).toEqual({ regexFilter: 'banner\\d+\\.gif', resourceTypes: ['image'] });
  });

  it.each(['/ad(?=x)/', '/ad(?!x)/', '/(?<=a)d/', '/(a)\\1/', '/a++/'])(
    'конструкции, несовместимые с RE2, пропускаются: %s',
    (line) => {
      expect(skipped(line, { verifyRegex: allowAll }).skip).toBe('regex-unsupported');
    },
  );

  it('длинный regex не отбрасывается по числу символов — решает isRegexSupported', () => {
    // Предел — 2 КБ скомпилированного RE2, его проверяет Chromium. 300 символов «a» — это
    // примерно 300 байт, проходит; изменивший вердикт верификатор отбрасывает правило.
    expect(convert(`/${'a'.repeat(300)}/`, { verifyRegex: allowAll }).rules).toHaveLength(1);
    expect(
      skipped(`/${'a'.repeat(300)}/`, {
        verifyRegex: () => skip('regex-unsupported', 'memoryLimitExceeded'),
      }).skip,
    ).toBe('regex-unsupported');
  });

  it('некорректный regex пропускается', () => {
    expect(skipped('/ad[/', { verifyRegex: allowAll }).skip).toBe('regex-invalid');
  });

  it('решение внешней проверки (isRegexSupported) учитывается, включая регистр', () => {
    const calls: [string, boolean][] = [];
    const verifier: RegexVerifier = (regex, caseSensitive) => {
      calls.push([regex, caseSensitive]);
      return skip('regex-unsupported', 'memoryLimitExceeded');
    };
    expect(skipped('/a.{100,}/$match-case', { verifyRegex: verifier })).toEqual({
      skip: 'regex-unsupported',
      detail: 'memoryLimitExceeded',
    });
    expect(calls).toEqual([['a.{100,}', true]]);
  });
});

describe('пропуск неподдерживаемого', () => {
  it.each([
    ['*$popunder,domain=a.com', 'popunder'],
    ['||a.com^$popunder,3p', 'popunder'],
    ['|javascript:*setTimeout$popup', 'popup-scheme'],
    ['|about:$popup,domain=a.com', 'popup-scheme'],
    ['$popup', 'too-broad'],
    ['*$popup,third-party', 'too-broad'],
    ['||a.com^$badfilter', 'badfilter'],
    ['||a.com^$urlskip=?url', 'unsupported-option'],
    ['||a.com^$strict1p', 'unsupported-option'],
    ['||a.com^$replace=/a/b/', 'unsupported-option'],
    ['||a.com^$foobar', 'unknown-option'],
    ['||a.com^$domain=~google.*', 'entity-domain'],
    ['||a.com^$domain=~[::1]', 'invalid-domain'],
    ['/addyn|*|adtech;', 'invalid-pattern'],
    ['/ad banner.gif', 'invalid-pattern'],
    ['*', 'too-broad'],
    // Одни якоря ограничений не задают: «||» совпал бы с любым адресом.
    ['||', 'too-broad'],
    ['|', 'too-broad'],
    ['|*|', 'too-broad'],
    ['||^', 'too-broad'],
    ['*$third-party', 'too-broad'],
  ])('%s → %s', (line, reason) => {
    expect(skipped(line).skip).toBe(reason);
  });

  it('деталь причины содержит имя модификатора', () => {
    expect(skipped('||a.com^$urlskip=?url')).toEqual({
      skip: 'unsupported-option',
      detail: 'urlskip',
    });
  });

  it('пустой модификатор «$_» (AdGuard, uBO) ничего не меняет', () => {
    expect(convertNetworkFilter('||a.com/ad.js$script,_____,third-party')).toEqual(
      convertNetworkFilter('||a.com/ad.js$script,third-party'),
    );
  });
});
