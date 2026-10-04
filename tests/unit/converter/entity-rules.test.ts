import { describe, expect, it } from 'vitest';
import { buildEntityRules } from '../../../src/converter/entity-rules.ts';
import {
  convertNetworkFilter,
  ENTITY_PLACEHOLDER,
  type ConvertedRule,
  type NetworkConversion,
  type RedirectResolver,
} from '../../../src/converter/network.ts';
import { isSkip } from '../../../src/converter/reasons.ts';
import { blockedHosts, buildRuleset } from '../../../src/converter/ruleset.ts';

const resolveRedirect: RedirectResolver = (name) =>
  name === 'noopjs' ? { path: '/war/noop.js', types: ['script'] } : null;

function convert(line: string): NetworkConversion {
  const result = convertNetworkFilter(line, { resolveRedirect });
  if (isSkip(result)) throw new Error(`Ожидалась конвертация «${line}», пропуск ${result.skip}`);
  return result;
}

const rules = (...lines: string[]): ConvertedRule[] => lines.flatMap((l) => [...convert(l).rules]);

describe('конвертер: entity в $domain=', () => {
  it('только entity — шаблон с доменом-заглушкой, без статического правила', () => {
    const result = convert('||ads.example^$script,domain=fmovies.*|kino.*');
    expect(result.rules).toEqual([
      {
        rule: {
          priority: 1,
          action: { type: 'block' },
          condition: {
            urlFilter: '||ads.example^',
            initiatorDomains: [ENTITY_PLACEHOLDER],
            resourceTypes: ['script'],
          },
        },
        mergeHost: null,
        entities: ['fmovies.*', 'kino.*'],
      },
    ]);
  });

  it('entity рядом с обычными доменами — и обычное правило, и шаблон', () => {
    const [plain, template] = convert('/ad.js$domain=yandex.*|yandex.ru|ya.ru|~mail.ya.ru').rules;
    expect(plain!.entities).toBeUndefined();
    expect(plain!.rule.condition).toEqual({
      urlFilter: '/ad.js',
      initiatorDomains: ['ya.ru', 'yandex.ru'],
      excludedInitiatorDomains: ['mail.ya.ru'],
    });
    expect(template!.entities).toEqual(['yandex.*']);
    expect(template!.rule.condition).toEqual({
      urlFilter: '/ad.js',
      initiatorDomains: [ENTITY_PLACEHOLDER],
      excludedInitiatorDomains: ['mail.ya.ru'],
    });
  });

  it('исключения, подмена и модификаторы тоже становятся шаблонами', () => {
    expect(convert('@@||cdn.example^$script,domain=site.*').rules[0]).toMatchObject({
      rule: { action: { type: 'allow' } },
      entities: ['site.*'],
    });
    const redirect = convert('||ads.example/x.js$script,redirect=noopjs,domain=site.*').rules;
    expect(redirect.map((r) => [r.rule.action.type, r.entities])).toEqual([
      ['redirect', ['site.*']],
    ]);
    // Правило для самой страницы: домен страницы — requestDomains.
    const csp = convert("$csp=script-src 'none',domain=site.*").rules;
    expect(csp.map((r) => r.rule.condition)).toEqual([
      { requestDomains: [ENTITY_PLACEHOLDER], resourceTypes: ['main_frame'] },
      { initiatorDomains: [ENTITY_PLACEHOLDER], resourceTypes: ['sub_frame'] },
    ]);
  });

  it('исключения косметики получают имена entity, а не заглушку', () => {
    expect(convert('@@$generichide,domain=site.*|kino.*|plain.com')).toMatchObject({
      rules: [],
      hostExceptions: [
        { kind: 'generichide', domains: ['plain.com'] },
        { kind: 'generichide', domains: ['kino.*', 'site.*'] },
      ],
    });
  });

  it('исключение модификатора только для entity — пропуск, а не пустая конвертация', () => {
    expect(
      convertNetworkFilter('@@||ads.example/x.js$xhr,redirect-rule,domain=site.*', {
        resolveRedirect,
      }),
    ).toEqual({ skip: 'entity-domain' });
    // Вместе с обычным доменом исключение остаётся — для него.
    expect(
      convert('@@||ads.example/x.js$xhr,redirect-rule,domain=site.*|plain.com').modifierExceptions,
    ).toMatchObject([{ kind: 'redirect', includeDomains: ['plain.com'] }]);
  });

  it('исключение косметики с доменом из шаблона адреса не зависит от entity в $domain=', () => {
    expect(convert('@@||x.example^$ghide,domain=site.*').hostExceptions).toEqual([
      { kind: 'generichide', domains: ['x.example'] },
    ]);
    expect(convert('@@||x.example^$ghide,domain=site.*|plain.com').hostExceptions).toEqual([
      { kind: 'generichide', domains: ['x.example'] },
    ]);
  });

  it('исключаемая entity по-прежнему пропуск', () => {
    expect(convertNetworkFilter('/ad.js$domain=a.com|~sub.a.*')).toEqual({ skip: 'entity-domain' });
    expect(convertNetworkFilter('/ad.js$domain=~site.*')).toEqual({ skip: 'entity-domain' });
  });
});

describe('buildEntityRules', () => {
  it('шаблоны не попадают в статический ruleset', () => {
    const input = rules('||a.example^$script,domain=site.*|plain.com', '||b.example^');
    const { rules: built } = buildRuleset(input);
    expect(built.map((r) => r.condition)).toEqual([
      { urlFilter: '||a.example^', initiatorDomains: ['plain.com'], resourceTypes: ['script'] },
      { urlFilter: '||b.example^' },
    ]);
    expect(JSON.stringify(built)).not.toContain(ENTITY_PLACEHOLDER);
  });

  it('вырезает заглушку, запоминает поле; блокирующие шаблоны — первыми', () => {
    const file = buildEntityRules([
      {
        id: 'easylist',
        rules: rules(
          '@@||cdn.example^$script,domain=site.*',
          '||ads.example^$script,domain=site.*|kino.*',
          '$removeparam=utm,domain=shop.*',
          // Повтор и обычный фильтр в шаблоны не попадают.
          '||ads.example^$script,domain=kino.*|site.*',
          '||plain.example^',
        ),
      },
      { id: 'ublock', rules: rules('||ads.example/x.js$script,redirect=noopjs,domain=site.*') },
    ]);
    expect(file.blockCount).toBe(2);
    expect(file.templates).toEqual([
      {
        list: 'easylist',
        entities: ['kino.*', 'site.*'],
        field: 'initiatorDomains',
        rule: {
          priority: 1,
          action: { type: 'block' },
          condition: { urlFilter: '||ads.example^', resourceTypes: ['script'] },
        },
      },
      {
        list: 'ublock',
        entities: ['site.*'],
        field: 'initiatorDomains',
        rule: {
          priority: 2,
          action: { type: 'redirect', redirect: { extensionPath: '/war/noop.js' } },
          condition: { urlFilter: '||ads.example/x.js', resourceTypes: ['script'] },
        },
      },
      {
        list: 'easylist',
        entities: ['site.*'],
        field: 'initiatorDomains',
        rule: {
          priority: 2,
          action: { type: 'allow' },
          condition: { urlFilter: '||cdn.example^', resourceTypes: ['script'] },
        },
      },
      {
        list: 'easylist',
        entities: ['shop.*'],
        field: 'requestDomains',
        rule: {
          priority: 1,
          action: {
            type: 'redirect',
            redirect: { transform: { queryTransform: { removeParams: ['utm'] } } },
          },
          condition: { resourceTypes: ['main_frame'] },
        },
      },
      {
        list: 'easylist',
        entities: ['shop.*'],
        field: 'initiatorDomains',
        rule: {
          priority: 1,
          action: {
            type: 'redirect',
            redirect: { transform: { queryTransform: { removeParams: ['utm'] } } },
          },
          condition: { resourceTypes: ['sub_frame', 'xmlhttprequest'] },
        },
      },
    ]);
  });

  it('$redirect-rule для entity остаётся, только если хост блокируется всегда', () => {
    const blocking = rules('||blocked.example^');
    const input = rules(
      '||blocked.example^$script,redirect-rule=noopjs,domain=site.*',
      '||free.example^$script,redirect-rule=noopjs,domain=site.*',
    );
    const file = buildEntityRules([{ id: 'ublock', rules: input }], {
      blockedHosts: blockedHosts([blocking]),
    });
    expect(file.templates.map((t) => t.rule.condition)).toEqual([
      { urlFilter: '||blocked.example^', resourceTypes: ['script'] },
    ]);
  });

  it('исключение модификатора отменяет шаблон; от $redirect остаётся блокировка', () => {
    const exception = convert('@@||ads.example/x.js$redirect').modifierExceptions;
    const file = buildEntityRules(
      [{ id: 'ublock', rules: rules('||ads.example/x.js$script,redirect=noopjs,domain=site.*') }],
      { modifierExceptions: exception },
    );
    expect(file.templates.map((t) => [t.rule.action, t.entities])).toEqual([
      [{ type: 'block' }, ['site.*']],
    ]);
    expect(file.blockCount).toBe(1);
  });
});
