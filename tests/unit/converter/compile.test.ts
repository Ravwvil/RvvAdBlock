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
/banner.gif$popunder
/x$urlskip=?url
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
      skipped: { popunder: 1, 'unsupported-option:urlskip': 1 },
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

  it('фильтры $popup собираются отдельно от правил DNR', () => {
    const { network, popups, stats } = compileList(
      '||ad.example^$popup\n@@||ok.example^$popup\n||both.example^$document,popup\n',
    );
    expect(stats.network).toEqual({ total: 3, converted: 3, skipped: {} });
    expect(popups).toEqual([
      { exception: false, rule: { h: 'ad.example' } },
      { exception: true, rule: { h: 'ok.example' } },
      { exception: false, rule: { h: 'both.example' } },
    ]);
    // Правило DNR даёт только часть $document третьего фильтра.
    expect(network.map((r) => r.rule.condition)).toEqual([
      { urlFilter: '||both.example^', resourceTypes: ['main_frame'] },
    ]);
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
    expect(report).toMatch(/popunder\s+1\s+\$popunder/);
    expect(report).toMatch(/unsupported-option:urlskip\s+1/);
    expect(report).toMatch(/GUARANTEED_MINIMUM_STATIC_RULES\s+3 \/ 30000/);
  });
});
