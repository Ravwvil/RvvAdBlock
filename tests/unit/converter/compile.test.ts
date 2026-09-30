import { describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import { checkStaticLimits } from '../../../src/converter/limits.ts';
import { formatReport } from '../../../src/converter/report.ts';
import { buildRuleset } from '../../../src/converter/ruleset.ts';

const LIST = `[Adblock Plus 2.0]
! Title: Test
! Комментарий

||ads.example.com^
||tracker.example.net^$third-party
@@||example.com/ok.js
/banner.gif$popup
/x$header=via:1.1
##.ad
example.com#@#.ad
example.com#?#div:-abp-has(.ad)
example.com##+js(noop)
`;

describe('compileList', () => {
  it('считает строки по категориям и причинам пропуска', () => {
    const { stats, network, cosmetic, hostExceptions } = compileList(LIST);
    expect(stats.lines).toBe(14);
    expect(stats.ignored).toBe(5);
    expect(stats.network).toEqual({
      total: 5,
      converted: 3,
      skipped: { popup: 1, 'unsupported-option:header': 1 },
    });
    expect(stats.cosmetic).toEqual({
      total: 4,
      converted: 3,
      skipped: { scriptlet: 1 },
    });
    expect(network).toHaveLength(3);
    // «#?#div:-abp-has(.ad)» — обычный CSS :has().
    expect(cosmetic.map((c) => c.selector)).toEqual(['.ad', '.ad', 'div:has(.ad)']);
    expect(hostExceptions).toEqual([]);
  });

  it('принимает CRLF', () => {
    expect(compileList('||a.com^\r\n||b.com^\r\n').stats.network.converted).toBe(2);
  });
});

describe('formatReport', () => {
  it('печатает сводку, причины пропуска и лимиты', () => {
    const compiled = compileList(LIST);
    const ruleset = buildRuleset(compiled.network);
    const report = formatReport(
      [{ id: 'test', title: 'Test', version: '1', stats: compiled.stats, ruleset: ruleset.stats }],
      checkStaticLimits([{ id: 'test', rules: ruleset.rules }]),
    );
    expect(report).toContain('Test (test), версия 1');
    expect(report).toMatch(/popup\s+1\s+\$popup/);
    expect(report).toMatch(/unsupported-option:header\s+1/);
    expect(report).toMatch(/GUARANTEED_MINIMUM_STATIC_RULES\s+3 \/ 30000/);
  });
});
