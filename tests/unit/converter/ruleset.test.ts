import { describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import { blockedHosts, buildRuleset } from '../../../src/converter/ruleset.ts';
import { stableStringify } from '../../../src/shared/stable-json.ts';

const build = (text: string) => buildRuleset(compileList(text).network);

describe('buildRuleset', () => {
  it('сливает ||host^ с одинаковыми опциями в одно правило с requestDomains', () => {
    const { rules } = build(
      ['||b.com^', '||a.com^', '||c.com^$third-party', '||d.com^$third-party'].join('\n'),
    );
    expect(rules).toEqual([
      {
        id: 1,
        priority: 1,
        action: { type: 'block' },
        condition: { requestDomains: ['a.com', 'b.com'] },
      },
      {
        id: 2,
        priority: 1,
        action: { type: 'block' },
        condition: { domainType: 'thirdParty', requestDomains: ['c.com', 'd.com'] },
      },
    ]);
  });

  it('одиночный ||host^ остаётся с urlFilter', () => {
    expect(build('||only.com^$script').rules[0]!.condition).toEqual({
      urlFilter: '||only.com^',
      resourceTypes: ['script'],
    });
  });

  it('убирает поддомены, если в группе уже есть родительский домен', () => {
    const { rules, stats } = build('||example.com^\n||ads.example.com^\n||other.com^');
    expect(rules[0]!.condition.requestDomains).toEqual(['example.com', 'other.com']);
    expect(stats.redundantDomains).toBe(1);
    expect(stats.mergedFilters).toBe(3);
    expect(stats.mergedRules).toBe(1);
  });

  it('удаляет дубликаты', () => {
    const { rules, stats } = build('/ad.js\n/ad.js\n/ad.js$script');
    expect(rules).toHaveLength(2);
    expect(stats.duplicates).toBe(1);
  });

  it('сначала блокирующие правила, потом исключения; blockMaxId — граница', () => {
    const { rules, blockMaxId, stats } = build(
      ['@@||good.com/ad.js', '/ad1.js', '@@||x.com^$document', '/ad2.js'].join('\n'),
    );
    expect(rules.map((r) => [r.id, r.action.type])).toEqual([
      [1, 'block'],
      [2, 'block'],
      [3, 'allow'],
      [4, 'allowAllRequests'],
    ]);
    expect(blockMaxId).toBe(2);
    expect(stats).toMatchObject({ rules: 4, block: 2, allow: 1, allowAllRequests: 1 });
  });

  it('исключения @@||host^ сливаются отдельно от блокировок', () => {
    const { rules } = build('||a.com^\n||b.com^\n@@||c.com^\n@@||d.com^');
    expect(rules.map((r) => [r.action.type, r.condition.requestDomains])).toEqual([
      ['block', ['a.com', 'b.com']],
      ['allow', ['c.com', 'd.com']],
    ]);
  });
});

describe('buildRuleset: модификаторы', () => {
  const resolveRedirect = (name: string) =>
    name === 'noopjs' ? { path: '/war/noop.js', types: ['script' as const] } : null;
  const buildWith = (text: string) => {
    const compiled = compileList(text, { resolveRedirect });
    return buildRuleset(compiled.network, { modifierExceptions: compiled.modifierExceptions });
  };

  it('подмена на заглушку считается блокировкой: id до blockMaxId', () => {
    const { rules, blockMaxId, stats } = buildWith(
      [
        '@@||ok.com/x.js',
        '$removeparam=utm_source',
        '||a.com/x.js$script,redirect=noopjs',
        '/ad1.js',
      ].join('\n'),
    );
    expect(rules.map((r) => r.action.type)).toEqual(['redirect', 'block', 'allow', 'redirect']);
    expect(blockMaxId).toBe(2);
    expect(stats).toMatchObject({ redirect: 1, removeparam: 1, block: 1, allow: 1 });
  });

  it('$removeparam с одинаковым условием сливаются в одно правило', () => {
    const { rules } = buildWith(
      '$removeparam=utm_source\n$removeparam=fbclid\n$removeparam=gclid,domain=a.com',
    );
    expect(rules.map((r) => r.action)).toEqual([
      {
        type: 'redirect',
        redirect: { transform: { queryTransform: { removeParams: ['fbclid', 'utm_source'] } } },
      },
      {
        type: 'redirect',
        redirect: { transform: { queryTransform: { removeParams: ['gclid'] } } },
      },
      {
        type: 'redirect',
        redirect: { transform: { queryTransform: { removeParams: ['gclid'] } } },
      },
    ]);
  });

  describe('$redirect-rule — только там, где хост блокируется всегда', () => {
    const buildAll = (text: string) => {
      const compiled = compileList(text, { resolveRedirect });
      return buildRuleset(compiled.network, { blockedHosts: blockedHosts([compiled.network]) });
    };
    const redirects = (text: string) =>
      buildAll(text).rules.filter((r) => r.action.type === 'redirect');

    it('хост или его родительский домен заблокирован без условий — подмена остаётся', () => {
      expect(
        redirects('||ads.com^\n||ads.com/tag.js$script,redirect-rule=noopjs')[0]?.condition,
      ).toEqual({ urlFilter: '||ads.com/tag.js', resourceTypes: ['script'] });
      expect(redirects('||ads.com^\n||cdn.ads.com^$script,redirect-rule=noopjs')).toHaveLength(1);
    });

    it('блокировки нет или она условная — правило отбрасывается', () => {
      for (const text of [
        '||site.com^$script,1p,redirect-rule=noopjs',
        '||ads.com^$domain=a.com\n||ads.com^$script,redirect-rule=noopjs',
        '||ads.com^$script\n||ads.com^$script,redirect-rule=noopjs',
        '||ads.com/path/\n||ads.com^$script,redirect-rule=noopjs',
        '@@||ads.com^\n||ads.com^$script,redirect-rule=noopjs',
      ]) {
        const built = buildAll(text);
        expect(
          built.rules.filter((r) => r.action.type === 'redirect'),
          text,
        ).toEqual([]);
        expect(built.stats.redirectRuleDropped, text).toBe(1);
      }
    });

    it('хост заблокирован только для других сайтов — подмена ограничена ими же', () => {
      expect(
        redirects('||ads.com^$third-party\n||ads.com^$script,redirect-rule=noopjs')[0]?.condition
          .domainType,
      ).toBe('thirdParty');
      expect(
        redirects('||ads.com^$third-party\n||ads.com^$script,1p,redirect-rule=noopjs'),
      ).toEqual([]);
    });

    it('без сведений о блокировках правило не попадает в ruleset', () => {
      const compiled = compileList('||ads.com^\n||ads.com^$script,redirect-rule=noopjs', {
        resolveRedirect,
      });
      const built = buildRuleset(compiled.network);
      expect(built.rules.map((r) => r.action.type)).toEqual(['block']);
    });

    it('блокировка из другого списка тоже считается', () => {
      const blocking = compileList('||ads.com^', { resolveRedirect });
      const redirecting = compileList('||ads.com^$script,redirect-rule=noopjs', {
        resolveRedirect,
      });
      const built = buildRuleset(redirecting.network, {
        blockedHosts: blockedHosts([blocking.network, redirecting.network]),
      });
      expect(built.rules.map((r) => r.action.type)).toEqual(['redirect']);
    });
  });

  it('исключения модификаторов применяются до слияния', () => {
    const { rules, stats } = buildWith(
      '||t1.com^$cookie\n||t2.com^$cookie\n||t3.com^$cookie\n@@||t2.com^$cookie',
    );
    expect(rules).toHaveLength(1);
    expect(rules[0]!.condition.requestDomains).toEqual(['t1.com', 't3.com']);
    expect(stats.modifierExceptions).toEqual({ dropped: 1, narrowed: 0 });
  });
});

describe('stableStringify', () => {
  it('не зависит от порядка ключей', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(
      stableStringify({ a: [2, { c: 4, d: 3 }], b: 1 }),
    );
  });
});
