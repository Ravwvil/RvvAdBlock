import { beforeAll, describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import { isSkip } from '../../../src/converter/reasons.ts';
import {
  parseScriptletFilter,
  type ScriptletFilter,
  type ScriptletParseOptions,
} from '../../../src/converter/scriptlet.ts';
import { withAdguardScriptlets } from '../../../scripts/lib/adguard-vendor.ts';
import {
  loadRedirectCatalog,
  loadScriptletLibrary,
  type ScriptletLibrary,
} from '../../../scripts/lib/ubo-vendor.ts';

let library: ScriptletLibrary;
let options: ScriptletParseOptions;

beforeAll(async () => {
  library = withAdguardScriptlets(await loadScriptletLibrary());
  options = { catalog: library.catalog, trusted: true };
});

function parse(line: string, overrides: Partial<ScriptletParseOptions> = {}): ScriptletFilter {
  const result = parseScriptletFilter(line, { ...options, ...overrides });
  if (result === null || isSkip(result)) {
    throw new Error(`Ожидался скриптлет «${line}», получено ${JSON.stringify(result)}`);
  }
  return result;
}

const skipOf = (line: string, overrides: Partial<ScriptletParseOptions> = {}) =>
  parseScriptletFilter(line, { ...options, ...overrides });

describe('разбор скриптлетов', () => {
  it('uBO: псевдоним → каноническое имя, мир, аргументы', () => {
    expect(parse('example.com,~sub.example.com##+js(set, adsEnabled, false)')).toEqual({
      exception: false,
      include: ['example.com'],
      exclude: ['sub.example.com'],
      scriptlet: { name: 'set-constant.js', world: 'MAIN', requiresTrust: false },
      args: ['adsEnabled', 'false'],
    });
    expect(parse('example.com##+js(rc, ad, .banner)').scriptlet?.world).toBe('ISOLATED');
  });

  it('аргументы разбираются парсером uBO: экранированная запятая, кавычки, пустые', () => {
    expect(parse('a.com##+js(rmnt, script, /a\\,b/)').args).toEqual(['script', '/a,b/']);
    expect(parse("a.com##+js(set, x, 'a, b')").args).toEqual(['x', 'a, b']);
    expect(parse('a.com##+js(xml-prune, VAST > Ad, , /tserver)').args).toEqual([
      'VAST > Ad',
      '',
      '/tserver',
    ]);
  });

  it('AdGuard //scriptlet(…) → скриптлет uBO, кавычки обязательны, префикс ubo-', () => {
    expect(parse("vk.com#%#//scriptlet('set-constant', 'noAdsAtAll', 'true')")).toMatchObject({
      include: ['vk.com'],
      scriptlet: { name: 'set-constant.js' },
      args: ['noAdsAtAll', 'true'],
    });
    expect(parse("a.com#%#//scriptlet('abort-current-inline-script', 'x')").scriptlet?.name).toBe(
      'abort-current-script.js',
    );
    expect(parse("a.com#%#//scriptlet('ubo-nostif.js', 'ad')").scriptlet?.name).toBe(
      'prevent-setTimeout.js',
    );
    expect(skipOf("a.com#%#//scriptlet('set-constant', x, 'true')")).toEqual({
      skip: 'invalid-scriptlet',
    });
  });

  it('заглушки-скрипты uBO тоже внедряются через +js', () => {
    expect(parse('a.com##+js(nofab)').scriptlet).toEqual({
      name: 'nofab.js',
      world: 'MAIN',
      requiresTrust: false,
    });
    expect(parse("a.com#%#//scriptlet('google-ima3')").scriptlet?.name).toBe('google-ima.js');
  });

  it('Google IMA DAI не попадает ни в скриптлеты, ни в заглушки $redirect', async () => {
    const redirects = await loadRedirectCatalog();
    for (const name of ['google-ima3-dai', 'google-ima-dai.js']) {
      expect(skipOf(`example.test#%#//scriptlet('${name}')`)).toEqual({
        skip: 'scriptlet-external-stream',
      });
      expect(redirects.resolve(name)).toBeNull();
    }
    expect(skipOf('example.test##+js(google-ima-dai)')).toEqual({
      skip: 'scriptlet-external-stream',
    });
    expect(parse('example.test#@#+js(google-ima3-dai)').exception).toBe(true);
    expect(redirects.resolve('google-ima3')?.path).toBe('/web_accessible_resources/google-ima.js');
  });

  it('замены в script с имитацией завершения рекламы отбрасываются для всех псевдонимов', () => {
    for (const name of [
      'trusted-rpnt',
      'rpnt',
      'replace-node-text',
      'trusted-replace-node-text.js',
    ]) {
      for (const replacement of ['/rewarded/complete', 'player.AIP_REWARDEDCOMPLETE()']) {
        expect(skipOf(`example.*##+js(${name}, SCRIPT, marker, ${replacement})`)).toEqual({
          skip: 'scriptlet-rewarded-completion',
        });
      }
    }
    // Удаление такого фрагмента, обычная замена и исключение по-прежнему допустимы.
    expect(parse('example.test##+js(rpnt, script, /rewarded/complete, removed)').args[2]).toBe(
      'removed',
    );
    expect(parse('example.test##+js(rpnt, script, flag, false)').args[2]).toBe('false');
    expect(parse('example.test##+js(rpnt, p, marker, /rewarded/complete)').args[0]).toBe('p');
    expect(parse('example.test#@#+js(rpnt, script, marker, /rewarded/complete)').exception).toBe(
      true,
    );
  });

  it('домены: entity, «>>», общий «*», IDN в punycode', () => {
    expect(parse('site.*,player.com>>,пример.рф##+js(nowoif)').include).toEqual([
      'site.*',
      'player.com>>',
      'xn--e1afmkfd.xn--p1ai',
    ]);
    const generic = parse('*,~edu,~bank.com##+js(nowoif)');
    expect(generic.include).toEqual(['*']);
    expect(generic.exclude).toEqual(['bank.com', 'edu']);
  });

  it('исключения: с аргументами и «#@#+js()» — отключить все', () => {
    expect(parse('a.com#@#+js(set, x, 1)')).toMatchObject({ exception: true, include: ['a.com'] });
    expect(parse('a.com#@#+js()')).toMatchObject({ exception: true, scriptlet: null, args: [] });
    expect(skipOf('a.com##+js()')).toEqual({ skip: 'invalid-scriptlet' });
  });

  it('trusted-* — только из доверенного списка (исключения — всегда)', () => {
    expect(parse('a.com##+js(trusted-set, x, 1)').scriptlet?.requiresTrust).toBe(true);
    expect(skipOf('a.com##+js(trusted-set, x, 1)', { trusted: false })).toEqual({
      skip: 'scriptlet-untrusted',
      detail: 'trusted-set-constant',
    });
    expect(parse('a.com#@#+js(trusted-set, x, 1)', { trusted: false }).exception).toBe(true);
  });

  it('правила для YouTube разбираются как любые: где им работать, решают настройки', () => {
    expect(parse('www.youtube.com##+js(set, a, 1)').include).toEqual(['www.youtube.com']);
    expect(parse('youtube.com,vk.com##+js(set, a, 1)').include).toEqual(['youtube.com', 'vk.com']);
  });

  it('выражение вместо домена: uBO /…/ и AdGuard [$domain=/…/]', () => {
    expect(parse('/^www\\.a\\d{1,2}\\.com$/,b.com,~/^m\\./##+js(nowoif)')).toMatchObject({
      include: ['/^www\\.a\\d{1,2}\\.com$/', 'b.com'],
      exclude: ['/^m\\./'],
    });
    expect(
      parse("[$domain=/hdreska|rezka/|kino.com]#%#//scriptlet('set-constant', 'x', '1')").include,
    ).toEqual(['/hdreska|rezka/', 'kino.com']);
    // Выражение сверяется с хостом документа, а не страницы-предка.
    expect(skipOf('/rezka/>>##+js(nowoif)')).toEqual({ skip: 'domain-syntax' });
    expect(skipOf('a.com/page/##+js(nowoif)')).toEqual({ skip: 'domain-syntax' });
  });

  it('модификаторы AdGuard: $domain работает, $path и $url — нет', () => {
    expect(parse("[$domain=a.com|b.com]#%#//scriptlet('set-constant', 'x', '1')").include).toEqual([
      'a.com',
      'b.com',
    ]);
    expect(skipOf("[$path=/maps]a.com#%#//scriptlet('set-constant', 'x', '1')")).toEqual({
      skip: 'adguard-modifier',
      detail: 'path',
    });
    expect(
      skipOf("[$url=/^https:\\/\\/[0-9a-z]{5}\\.[a-z]{2}\\//]#%#//scriptlet('nowoif')"),
    ).toEqual({
      skip: 'adguard-modifier',
      detail: 'url',
    });
  });

  it('скриптлеты AdGuard, которых нет в uBO; trusted-* — только из доверенного списка', () => {
    expect(
      parse("a.com#%#//scriptlet('prevent-element-src-loading', 'script', 'ads.js')"),
    ).toMatchObject({
      scriptlet: { name: 'prevent-element-src-loading', world: 'MAIN', requiresTrust: false },
      args: ['script', 'ads.js'],
    });
    const trusted = "a.com#%#//scriptlet('trusted-json-set', 'JSON.parse', 'vast', '0')";
    expect(parse(trusted).scriptlet?.requiresTrust).toBe(true);
    expect(skipOf(trusted, { trusted: false })).toEqual({
      skip: 'scriptlet-untrusted',
      detail: 'trusted-json-set',
    });
  });

  it('trusted-create-element: элемент с кодом из списка не создаётся', () => {
    const rule = (args: string): string => `a.com#%#//scriptlet('trusted-create-element', ${args})`;
    expect(parse(rule("'body', 'div', 'class=\"x\"'")).scriptlet?.name).toBe(
      'trusted-create-element',
    );
    for (const args of [
      "'body', 'script', '', 'window.ads = 1'",
      "'head', 'SCRIPT', 'src=\"https://cdn.example/a.js\"'",
      "'body', 'img', 'src=\"x\" onerror=\"go()\"'",
      "'body', 'iframe', 'srcdoc=\"<p>x</p>\"'",
      "'body', 'a', 'href=\"javascript:go()\"'",
      "'body', 'a', 'href=\"&#106;avascript:go()\"'",
      "'body', 'iframe', 'src=\"data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==\"'",
    ]) {
      expect(skipOf(rule(args)), args).toEqual({ skip: 'js-injection' });
    }
    // Исключение такого правила разбирается: оно ничего не выполняет.
    expect(
      parse("a.com#@%#//scriptlet('trusted-create-element', 'body', 'script', '', 'x')").exception,
    ).toBe(true);
  });

  it('trusted-create-html (uBO): разметка с кодом из списка не вставляется', () => {
    expect(
      parse('a.com##+js(trusted-create-html, head, <div id="ad-test"></div>)').scriptlet?.name,
    ).toBe('trusted-create-html.js');
    for (const html of [
      "<img src='x' onerror='go()'>",
      '<img src="x" ONLOAD="go()">',
      '<script>go()</script>',
      '<iframe srcdoc="<b>x</b>"></iframe>',
      '<a href="javascript:go()">x</a>',
      // Сущности и таб в схеме: браузер их раскодирует, проверка — по нормализованной строке.
      '<a href="&#106;avascript:go()">x</a>',
      '<a href="&#x6A;avascript:go()">x</a>',
      '<a href="java&#9;script:go()">x</a>',
      '<img src=x onerror=go()>',
      // data:-документ во фрейме выполняет скрипт в непрозрачном origin.
      '<iframe src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="></iframe>',
      '<object data="data:text/html,<script>go()</script>"></object>',
    ]) {
      expect(skipOf(`a.com##+js(trusted-create-html, head, ${html})`), html).toEqual({
        skip: 'js-injection',
      });
    }
    // Разметка без кода — как прежде, вставляется.
    expect(
      parse('a.com##+js(trusted-create-html, head, <iframe src="https://ok.example/e"></iframe>)')
        .scriptlet?.name,
    ).toBe('trusted-create-html.js');
  });

  it('неизвестные и JS-вставки AdGuard пропускаются', () => {
    expect(skipOf('a.com##+js(nope-scriptlet)')).toEqual({
      skip: 'scriptlet-unknown',
      detail: 'nope-scriptlet',
    });
    expect(skipOf('a.com#%#window.ads = false;')).toEqual({ skip: 'js-injection' });
    // Обычная косметика — не скриптлет.
    expect(skipOf('a.com##.ad')).toBeNull();
  });
});

describe('compileList со скриптлетами', () => {
  it('считает скриптлеты отдельной категорией', () => {
    const { stats, scriptlets, cosmetic } = compileList(
      ['a.com##+js(set, x, 1)', 'a.com##+js(nope)', 'a.com##.ad', 'a.com#%#alert(1)'].join('\n'),
      { scriptlets: options },
    );
    expect(stats.scriptlet).toEqual({
      total: 3,
      converted: 1,
      skipped: { 'scriptlet-unknown:nope': 1, 'js-injection': 1 },
    });
    expect(scriptlets).toHaveLength(1);
    expect(cosmetic).toHaveLength(1);
  });

  it('без таблицы скриптлетов строка +js пропускается как раньше', () => {
    expect(compileList('a.com##+js(set, x, 1)').stats.cosmetic.skipped).toEqual({ scriptlet: 1 });
  });
});

describe('код скриптлетов uBO', () => {
  it('функция вместе со всеми зависимостями, каждая один раз', () => {
    const code = library.source(['set-constant.js', 'abort-on-property-read.js']);
    expect(code).toContain('function setConstant(');
    expect(code).toContain('function setConstantFn(');
    expect(code).toContain('function safeSelf(');
    expect(code.match(/function safeSelf\(/g)).toHaveLength(1);
    expect(library.functionName('set-constant.js')).toBe('setConstant');
  });
});
