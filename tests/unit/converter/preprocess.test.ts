import { describe, expect, it } from 'vitest';
import { compileList } from '../../../src/converter/compile.ts';
import { evaluateCondition, preprocessLines } from '../../../src/converter/preprocess.ts';

describe('evaluateCondition', () => {
  it.each([
    ['env_chromium', true],
    ['env_mv3', true],
    ['ext_ubol', true],
    ['env_firefox', false],
    ['ext_abp', false],
    ['cap_html_filtering', false],
    ['!env_firefox', true],
    ['!ext_ubol', false],
    ['env_chromium && env_mv3', true],
    ['env_chromium && env_firefox', false],
    ['env_firefox || env_chromium', true],
    ['!(env_firefox || env_safari)', true],
    ['(adguard_ext_chromium)', false],
    ['env_chromium && !(env_mobile || cap_html_filtering)', true],
    ['false', false],
    ['unknown_token', false],
  ])('%s → %s', (expr, expected) => {
    expect(evaluateCondition(expr)).toBe(expected);
  });

  it.each(['', '&&', 'env_chromium &&', '(env_chromium', 'env_chromium)', 'a b', 'env-chromium'])(
    'некорректное выражение «%s» — ложь',
    (expr) => {
      expect(evaluateCondition(expr)).toBe(false);
    },
  );
});

describe('preprocessLines', () => {
  it('оставляет только активные ветви, включая вложенные', () => {
    const { lines, excluded } = preprocessLines([
      'a',
      '!#if env_chromium',
      'b',
      '!#if env_firefox',
      'c',
      '!#else',
      'd',
      '!#endif',
      '!#else',
      'e',
      '!#endif',
      '!#if ext_abp',
      'f',
      '!#if env_chromium',
      'g',
      '!#endif',
      '!#endif',
      'h',
    ]);
    expect(lines).toEqual(['a', 'b', 'd', 'h']);
    expect(excluded).toBe(4); // c, e, f, g
  });

  it('лишний !#endif и !#else без !#if не ломают разбор', () => {
    expect(preprocessLines(['!#endif', 'a', '!#else', 'b']).lines).toEqual(['a', 'b']);
  });
});

describe('compileList с директивами', () => {
  it('правила из ложных ветвей не конвертируются и считаются отдельно', () => {
    const { network, stats } = compileList(
      [
        '||always.com^',
        '!#if ext_abp',
        '||abp-only.com^',
        '!#else',
        '||not-abp.com^',
        '!#endif',
      ].join('\n'),
    );
    expect(network.map((r) => r.rule.condition.urlFilter)).toEqual([
      '||always.com^',
      '||not-abp.com^',
    ]);
    expect(stats.conditionalExcluded).toBe(1);
    expect(stats.ignored).toBe(3);
  });
});
