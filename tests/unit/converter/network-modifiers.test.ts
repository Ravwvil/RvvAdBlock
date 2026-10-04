import { describe, expect, it } from 'vitest';
import {
  convertNetworkFilter,
  type NetworkConversion,
  type RedirectResolver,
  type RedirectTarget,
} from '../../../src/converter/network.ts';
import { isSkip, type Skip } from '../../../src/converter/reasons.ts';

const SCRIPT_LIKE: RedirectTarget['types'] = ['object', 'other', 'script', 'xmlhttprequest'];
const TARGETS: Record<string, RedirectTarget> = {
  'noop.js': { path: '/war/noop.js', types: SCRIPT_LIKE },
  'noop-1s.mp4': {
    path: '/war/noop-1s.mp4',
    types: ['media', 'object', 'other', 'xmlhttprequest'],
  },
  'noop-vast3.xml': { path: '/war/noop-vast3.xml', types: ['object', 'other', 'xmlhttprequest'] },
  empty: { path: '/war/empty', types: ['image', 'media', 'script', 'xmlhttprequest'] },
};
const ALIASES: Record<string, string> = {
  noopjs: 'noop.js',
  'abp-resource:blank-js': 'noop.js',
  'noopmp4-1s': 'noop-1s.mp4',
  'noopvast-3.0': 'noop-vast3.xml',
};
const resolveRedirect: RedirectResolver = (name) => TARGETS[ALIASES[name] ?? name] ?? null;

function convert(line: string): NetworkConversion {
  const result = convertNetworkFilter(line, { resolveRedirect });
  if (isSkip(result)) throw new Error(`Ожидалась конвертация «${line}», получен ${result.skip}`);
  return result;
}

function skipped(line: string): Skip {
  const result = convertNetworkFilter(line, { resolveRedirect });
  if (!isSkip(result)) throw new Error(`Ожидался пропуск «${line}»`);
  return result;
}

const rules = (line: string) => convert(line).rules.map((r) => r.rule);

describe('$redirect — подмена на заглушку', () => {
  it('тип фильтра подходит к заглушке → одно правило redirect выше блокировки', () => {
    expect(rules('||a.com/ad.js$script,redirect=noopjs')).toEqual([
      {
        priority: 2,
        action: { type: 'redirect', redirect: { extensionPath: '/war/noop.js' } },
        condition: { urlFilter: '||a.com/ad.js', resourceTypes: ['script'] },
      },
    ]);
  });

  it('без типа: перенаправление подходящих типов и блокировка остальных', () => {
    expect(rules('||a.com/ad$redirect=noop.js')).toEqual([
      {
        priority: 2,
        action: { type: 'redirect', redirect: { extensionPath: '/war/noop.js' } },
        condition: { urlFilter: '||a.com/ad', resourceTypes: SCRIPT_LIKE },
      },
      { priority: 1, action: { type: 'block' }, condition: { urlFilter: '||a.com/ad' } },
    ]);
  });

  it('типы, которым заглушка не подходит, блокируются', () => {
    const [redirect, block] = rules('||a.com/ad$script,image,redirect=noopjs');
    expect(redirect?.condition.resourceTypes).toEqual(['script']);
    expect(block).toEqual({
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: '||a.com/ad', resourceTypes: ['image'] },
    });
  });

  it('$important поднимает перенаправление над $important-блокировками', () => {
    const [redirect, block] = rules('||a.com/ad$redirect=noopjs,important');
    expect(redirect?.priority).toBe(4);
    expect(block?.priority).toBe(3);
  });

  it('приоритет uBO «:5» и «:-1» отбрасывается', () => {
    expect(rules('||a.com/ad.js$script,redirect=noopjs:5')[0]?.action).toEqual(
      rules('||a.com/ad.js$script,redirect=noopjs')[0]?.action,
    );
    expect(rules('||a.com/x$xhr,redirect=noopvast-3.0:-1')[0]?.action).toEqual({
      type: 'redirect',
      redirect: { extensionPath: '/war/noop-vast3.xml' },
    });
  });

  it('$redirect-rule с хостом — подмена без блокировки, с пометкой «только если заблокировано»', () => {
    const converted = convert('||a.com/ad.js$redirect-rule=noopjs').rules;
    expect(converted).toHaveLength(1);
    expect(converted[0]).toMatchObject({
      rule: { action: { type: 'redirect' } },
      onlyIfBlocked: 'a.com',
    });
    // У обычного $redirect пометки нет: он блокирует сам.
    expect(convert('||a.com/ad.js$script,redirect=noopjs').rules[0]?.onlyIfBlocked).toBeUndefined();
  });

  it('$redirect-rule без хоста в шаблоне пропускается: иначе подменялись бы ресурсы сайтов', () => {
    for (const line of [
      '*$script,redirect-rule=noopjs,domain=a.com',
      // Из списка uBO: безусловная подмена ломала значки вида sprite.svg#name на всех сайтах.
      '*.svg#$image,redirect-rule=empty',
      '/images/ads.$image,redirect-rule=empty',
      '||www.*.com^$script,3p,redirect-rule=noopjs',
    ]) {
      expect(skipped(line).skip, line).toBe('redirect-rule-generic');
    }
  });

  it('неизвестная заглушка и неподходящий тип пропускаются', () => {
    expect(skipped('||a.com/x$redirect=nope.js')).toEqual({
      skip: 'redirect-unknown',
      detail: 'nope.js',
    });
    expect(skipped('||a.com/x$image,redirect=noopjs').skip).toBe('redirect-type-mismatch');
  });

  it('старые формы: $mp4, $empty, $rewrite=abp-resource:…', () => {
    expect(rules('||a.com/pre.mp4$mp4')[0]).toMatchObject({
      action: { redirect: { extensionPath: '/war/noop-1s.mp4' } },
      condition: { resourceTypes: ['media'] },
    });
    expect(rules('||a.com/x$xhr,empty')[0]?.action).toEqual({
      type: 'redirect',
      redirect: { extensionPath: '/war/empty' },
    });
    expect(
      rules('||a.com/ad.js$script,rewrite=abp-resource:blank-js,domain=b.com')[0],
    ).toMatchObject({
      action: { redirect: { extensionPath: '/war/noop.js' } },
    });
  });

  it('$domain= вместе с $to= для самой страницы — пересечение, а не замена', () => {
    const conditions = (line: string) => rules(line).map((r) => r.condition);
    // Страница должна подходить под оба условия: остаётся более узкий домен.
    expect(conditions('$removeparam=utm,domain=a.com,to=shop.a.com|b.com')).toEqual([
      { requestDomains: ['shop.a.com'], resourceTypes: ['main_frame'] },
      {
        initiatorDomains: ['a.com'],
        requestDomains: ['b.com', 'shop.a.com'],
        resourceTypes: ['sub_frame', 'xmlhttprequest'],
      },
    ]);
    // Общих доменов нет — правила для страницы нет, для остальных запросов оно остаётся.
    expect(conditions('$removeparam=utm,domain=a.com,to=b.com')).toEqual([
      {
        initiatorDomains: ['a.com'],
        requestDomains: ['b.com'],
        resourceTypes: ['sub_frame', 'xmlhttprequest'],
      },
    ]);
  });

  it('@@…$redirect и $redirect=none — исключения модификатора, а не allow', () => {
    for (const line of ['@@||a.com^$redirect', '||a.com^$redirect=none']) {
      expect(convert(line)).toEqual({
        rules: [],
        hostExceptions: [],
        popups: [],
        modifierExceptions: [
          {
            kind: 'redirect',
            value: null,
            pattern: '||a.com^',
            host: 'a.com',
            hostOnly: true,
            includeDomains: [],
            types: [],
          },
        ],
      });
    }
    expect(
      convert('@@||a.com/x.js$script,redirect=noopjs,domain=b.com').modifierExceptions,
    ).toEqual([
      {
        kind: 'redirect',
        value: '/war/noop.js',
        pattern: '||a.com/x.js',
        host: 'a.com',
        hostOnly: false,
        includeDomains: ['b.com'],
        types: ['script'],
      },
    ]);
  });
});

describe('$removeparam — удаление параметров из URL', () => {
  it('общий фильтр без адреса допустим; по умолчанию документы и xhr', () => {
    expect(rules('$removeparam=utm_source')).toEqual([
      {
        priority: 1,
        action: {
          type: 'redirect',
          redirect: { transform: { queryTransform: { removeParams: ['utm_source'] } } },
        },
        condition: { resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest'] },
      },
    ]);
  });

  it('без значения — удалить весь query', () => {
    expect(rules('||a.com/go?$removeparam')[0]?.action).toEqual({
      type: 'redirect',
      redirect: { transform: { query: '' } },
    });
  });

  it('$domain= для документа — это домен самой страницы (requestDomains)', () => {
    expect(rules('$removeparam=ref,domain=a.com').map((r) => r.condition)).toEqual([
      { resourceTypes: ['main_frame'], requestDomains: ['a.com'] },
      { initiatorDomains: ['a.com'], resourceTypes: ['sub_frame', 'xmlhttprequest'] },
    ]);
  });

  it('regex и «все, кроме» пропускаются', () => {
    expect(skipped('$removeparam=/^utm_/').detail).toBe('removeparam-pattern');
    expect(skipped('$removeparam=~id').detail).toBe('removeparam-pattern');
  });

  it('@@…$removeparam=x — исключение модификатора', () => {
    expect(convert('@@||a.com^$removeparam=tduid').modifierExceptions[0]).toMatchObject({
      kind: 'removeparam',
      value: 'tduid',
      host: 'a.com',
    });
  });
});

describe('$csp, $permissions, $cookie — заголовки', () => {
  it('$csp → append content-security-policy к ответу документа', () => {
    const { rules: converted } = convert("||a.com^$csp=script-src 'self'");
    expect(converted).toEqual([
      {
        rule: {
          priority: 3,
          action: {
            type: 'modifyHeaders',
            responseHeaders: [
              {
                header: 'content-security-policy',
                operation: 'append',
                value: "script-src 'self'",
              },
            ],
          },
          condition: { urlFilter: '||a.com^', resourceTypes: ['main_frame', 'sub_frame'] },
        },
        mergeHost: 'a.com',
        modifier: { kind: 'csp', value: "script-src 'self'" },
      },
    ]);
  });

  it('$csp с $domain= делится на страницу и фреймы', () => {
    expect(rules("$csp=worker-src 'none',domain=a.com").map((r) => r.condition)).toEqual([
      { resourceTypes: ['main_frame'], requestDomains: ['a.com'] },
      { initiatorDomains: ['a.com'], resourceTypes: ['sub_frame'] },
    ]);
  });

  it('экранированная запятая в значении', () => {
    expect(rules('||a.com^$csp=default-src a\\, b')[0]?.action).toMatchObject({
      responseHeaders: [{ value: 'default-src a, b' }],
    });
  });

  it('$csp без значения в блокирующем фильтре пропускается', () => {
    expect(skipped('||a.com^$csp').skip).toBe('invalid-option-value');
  });

  it('$permissions: директивы через «|» → через запятую', () => {
    expect(rules('||a.com^$permissions=autoplay=()|geolocation=()')[0]?.action).toEqual({
      type: 'modifyHeaders',
      responseHeaders: [
        { header: 'permissions-policy', operation: 'append', value: 'autoplay=(), geolocation=()' },
      ],
    });
  });

  it('$cookie без значения убирает cookie запроса и ответа; с именем — пропуск', () => {
    expect(rules('||tracker.com^$cookie')).toEqual([
      {
        priority: 3,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'cookie', operation: 'remove' }],
          responseHeaders: [{ header: 'set-cookie', operation: 'remove' }],
        },
        condition: { urlFilter: '||tracker.com^' },
      },
    ]);
    expect(skipped('||tracker.com^$cookie=uid').detail).toBe('cookie-value');
  });
});

describe('условия запроса: $denyallow, $to, $method, $all, $strict3p', () => {
  it('$denyallow → excludedRequestDomains', () => {
    expect(rules('*$script,denyallow=x.com|y.com,domain=a.com')[0]?.condition).toEqual({
      initiatorDomains: ['a.com'],
      excludedRequestDomains: ['x.com', 'y.com'],
      resourceTypes: ['script'],
    });
  });

  it('$to → requestDomains / excludedRequestDomains, без слияния', () => {
    const { rules: converted } = convert('*$script,to=x.com|~cdn.x.com,domain=a.com');
    expect(converted[0]?.rule.condition).toEqual({
      initiatorDomains: ['a.com'],
      requestDomains: ['x.com'],
      excludedRequestDomains: ['cdn.x.com'],
      resourceTypes: ['script'],
    });
    expect(convert('||x.com^$to=y.com').rules[0]?.mergeHost).toBeNull();
  });

  it('$method → requestMethods или excludedRequestMethods', () => {
    expect(rules('||a.com^$method=post|put')[0]?.condition.requestMethods).toEqual(['post', 'put']);
    expect(rules('||a.com^$method=~get')[0]?.condition.excludedRequestMethods).toEqual(['get']);
    expect(skipped('||a.com^$method=fetch').detail).toBe('method');
  });

  it('$all — все типы, включая саму страницу', () => {
    const types = rules('||bad.com^$all')[0]?.condition.resourceTypes;
    expect(types).toContain('main_frame');
    expect(types).toContain('script');
  });

  it('$strict3p → thirdParty (сужение)', () => {
    expect(rules('||a.com^$strict3p')[0]?.condition.domainType).toBe('thirdParty');
  });
});
