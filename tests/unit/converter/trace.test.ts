import { describe, expect, it } from 'vitest';
import { traceDynamicFilters, tracePredicate } from '../../../scripts/lib/trace-filters.ts';
import { BadfilterIndex } from '../../../src/converter/badfilter.ts';
import { collectBadfilters, compileList } from '../../../src/converter/compile.ts';
import { buildEntityRules } from '../../../src/converter/entity-rules.ts';
import { blockedHosts, buildRuleset } from '../../../src/converter/ruleset.ts';
import { ListTrace } from '../../../src/converter/trace.ts';
import { resolveRedirect } from '../helpers/convert.ts';

function convert(lines: string[], other = '') {
  const text = lines.join('\r\n');
  const badfilters = new BadfilterIndex();
  collectBadfilters(text, badfilters, 'easylist');
  collectBadfilters(other, badfilters, 'ublock');
  const trace = new ListTrace('easylist');
  const compiled = compileList(text, { trace, badfilters, resolveRedirect });
  const options = {
    modifierExceptions: compiled.modifierExceptions,
    blockedHosts: blockedHosts([compiled.network]),
  };
  const built = buildRuleset(compiled.network, { ...options, trace });
  const plain = compileList(text, { badfilters, resolveRedirect });
  expect(compiled).toEqual(plain);
  expect(built).toEqual(buildRuleset(plain.network, options));
  return trace.entries;
}

describe('локальная диагностика конвертации', () => {
  it('сохраняет номера до !#if, строки неактивных ветвей и деталь пропуска', () => {
    const entries = convert([
      '! Заголовок',
      '!#if env_firefox',
      '||off.test^',
      '||ads.test^$badfilter',
      '!#else',
      '||ads.test^',
      '  ||a.test^$urlskip=1  ',
      'site.test##^div',
      '!#endif',
    ]);
    expect(entries.map(({ line, reason }) => [line, reason])).toEqual([
      [3, 'conditional-excluded'],
      [4, 'conditional-excluded'],
      [6, undefined],
      [7, 'unsupported-option:urlskip'],
      [8, 'html-filter'],
    ]);
    expect(entries.filter(tracePredicate({ reason: 'unsupported-option' }))).toMatchObject([
      { rulesetId: 'easylist', line: 7, text: '  ||a.test^$urlskip=1  ' },
    ]);
  });

  it('показывает полную и частичную отмену по $badfilter другого списка', () => {
    const entries = convert(
      ['||ads.test^$third-party', '/pixel$from=a.test|b.test', '||ads.test^$script'],
      '!#if env_mv3\n||ads.test^$3p,badfilter\n/pixel$domain=a.test,badfilter\n!#endif',
    );
    expect(entries[0]).toMatchObject({
      reason: 'badfilter-cancelled',
      badfilters: [{ rulesetId: 'ublock', line: 2 }],
    });
    expect(entries[0]).not.toHaveProperty('rules');
    expect(entries[1]).toMatchObject({
      rewritten: '/pixel$from=b.test',
      badfilters: [{ rulesetId: 'ublock', line: 3 }],
      rules: [{ ruleId: 1 }],
    });
    expect(entries[2]).toMatchObject({ rules: [{ ruleId: 2 }] });
  });

  it('учитывает порядок id после слияния хостов, поддоменов, дублей и параметров', () => {
    const entries = convert([
      '@@||ok.test/pixel',
      '||a.test^',
      '||sub.a.test^',
      '||b.test^',
      '/ad.js',
      '/ad.js',
      '$removeparam=a',
      '$removeparam=b',
    ]);
    const sources = (rule: number) => entries.filter(tracePredicate({ list: 'easylist', rule }));
    expect(sources(1).map((entry) => entry.line)).toEqual([2, 3, 4]);
    expect(sources(1)[0]?.rules).toEqual([
      { ruleId: 1, action: 'block', sourceCount: 3, mergedBy: 'requestDomains' },
    ]);
    expect(sources(2).map((entry) => entry.line)).toEqual([5, 6]);
    expect(sources(2)[0]?.rules?.[0]?.mergedBy).toBe('duplicate');
    expect(sources(3).map((entry) => entry.line)).toEqual([1]);
    expect(sources(4).map((entry) => entry.line)).toEqual([7, 8]);
    expect(sources(4)[0]?.rules?.[0]?.mergedBy).toBe('removeParams');
    expect(entries.filter(tracePredicate({ list: 'ublock', rule: 1 }))).toEqual([]);
  });

  it('различает отбрасывание, запасную блокировку и разбиение одного фильтра', () => {
    const entries = convert([
      '||free.test^$script,redirect-rule=noopjs',
      '||example.test/file.js$script,redirect=noopjs',
      '@@||example.test/file.js$redirect',
      '$removeparam=a,domain=page.test',
      '/ad.js$domain=page.*',
      '@@||site.test^$generichide',
      '||ad.test^$popup',
    ]);
    expect(entries[0]?.reason).toBe('redirect-rule-dropped');
    expect(entries[1]).toMatchObject({
      reason: 'modifier-exception',
      rules: [{ action: 'block', ruleId: 1 }],
    });
    expect(entries[3]?.rules?.map(({ ruleId }) => ruleId)).toEqual([2, 3]);
    expect(entries[4]).not.toHaveProperty('rules');
    expect(entries[4]?.entities).toEqual(['page.*']);
    expect(entries[5]?.hostExceptions).toEqual([{ kind: 'generichide', domains: ['site.test'] }]);
    expect(entries[6]?.popups).toHaveLength(1);
  });

  it('ищет домен ресурса отдельно от домена страницы, игнорирует текст селектора', () => {
    const entries = convert([
      '||cdn.test^$from=site.test',
      '/ad.js$to=cdn.test,domain=~site.test',
      'site.test##[data-key="cdn.test"]',
      '||site.test^$domain=cdn.test',
      '@@||site.test/shop/$generichide',
      '||реклама.test^$script',
    ]);
    const find = (query: Parameters<typeof tracePredicate>[0]) =>
      entries.filter(tracePredicate(query)).map((entry) => entry.line);
    expect(find({ resource: 'cdn.test', page: 'site.test' })).toEqual([1, 2]);
    expect(find({ page: 'WWW.site.test.' })).toEqual([1, 2, 3, 5]);
    expect(find({ resource: 'site.test' })).toEqual([4]);
    expect(find({ resource: 'noncdn.test' })).toEqual([]);
    expect(find({ resource: 'xn--80aanufhx.test' })).toEqual([6]);
    expect(() => find({ resource: 'https://cdn.test/' })).toThrow(/домен/);
    expect(() => find({ rule: 1 })).toThrow(/--list/);
    expect(() => find({ list: 'other' })).toThrow(/список/);
  });
});

describe('диагностика site.*', () => {
  it('сохраняет источники дублей, разбиения и запасной блокировки после сортировки', () => {
    const trace = new ListTrace('ublock');
    const text = [
      "$csp=script-src 'none',domain=site.*",
      '||ads.test^$script,domain=site.*|kino.*',
      '||ads.test^$script,domain=kino.*|site.*',
      '||cdn.test/ad.js$script,redirect=noopjs,domain=site.*',
      '@@||cdn.test/ad.js$redirect',
      '||free.test^$script,redirect-rule=noopjs,domain=site.*',
    ].join('\n');
    const { network, modifierExceptions } = compileList(text, { trace, resolveRedirect });
    const input = [{ id: 'ublock' as const, rules: network }];
    const file = buildEntityRules(input, {
      modifierExceptions,
      traces: new Map([['ublock', trace]]),
    });
    expect(file).toEqual(buildEntityRules(input, { modifierExceptions }));
    expect(
      file.templates.map((template) => [
        template.field,
        template.rule.action,
        [...(trace.templates.get(template) ?? [])].map(({ line }) => line),
      ]),
    ).toMatchObject([
      ['initiatorDomains', { type: 'block' }, [2, 3]],
      ['initiatorDomains', { type: 'block' }, [4]],
      ['requestDomains', { type: 'modifyHeaders' }, [1]],
      ['initiatorDomains', { type: 'modifyHeaders' }, [1]],
    ]);
  });

  it('сводит визиты к доменам по PSL и исключает чужой поддомен', async () => {
    const visits = [
      'WWW.entitysite.platform.localhost.',
      'entitysite.company.localhost',
      'entitysite.localhost',
    ];
    const entries = await traceDynamicFilters('e2e', visits, { list: 'ublock', rule: 1000 });
    expect(entries).toMatchObject([
      {
        rulesetId: '_dynamic',
        ruleId: 1000,
        templateIndex: 0,
        list: 'ublock',
        enabledByDefault: true,
        entities: ['entitysite.*'],
        field: 'initiatorDomains',
        hosts: [
          {
            host: 'www.entitysite.platform.localhost',
            entity: 'entitysite.*',
            domain: 'entitysite.platform.localhost',
          },
          { host: 'entitysite.localhost', entity: 'entitysite.*', domain: 'entitysite.localhost' },
        ],
        rule: {
          id: 1000,
          condition: {
            initiatorDomains: ['entitysite.localhost', 'entitysite.platform.localhost'],
          },
        },
      },
    ]);
    expect(await traceDynamicFilters('e2e', visits, { list: 'easylist' })).toEqual([]);
    expect(await traceDynamicFilters('e2e', visits, { rule: 1001 })).toEqual([]);
  });

  it('не смешивает правило области защиты и параметры поиска статических правил с шаблонами', async () => {
    const hosts = ['entitysite.localhost'] as const;
    await expect(traceDynamicFilters('e2e', hosts, { rule: 1 })).rejects.toThrow(/--rule/);
    await expect(traceDynamicFilters('e2e', hosts, { page: hosts[0] })).rejects.toThrow(
      /--dynamic/,
    );
    await expect(traceDynamicFilters('e2e', ['https://site.test/path'])).rejects.toThrow(/домен/);
  });
});
