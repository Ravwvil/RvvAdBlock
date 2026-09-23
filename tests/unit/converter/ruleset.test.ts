import { describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import { buildRuleset, stableStringify } from '../../../src/converter/ruleset.ts';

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

describe('stableStringify', () => {
  it('не зависит от порядка ключей', () => {
    expect(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(
      stableStringify({ a: [2, { c: 4, d: 3 }], b: 1 }),
    );
  });
});
