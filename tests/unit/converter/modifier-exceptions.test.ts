import { describe, expect, it } from 'vitest';
import type { DnrCondition, DnrRuleDraft } from '../../../src/converter/dnr-types.ts';
import { applyModifierExceptions } from '../../../src/converter/modifier-exceptions.ts';
import type { ConvertedRule, ModifierException } from '../../../src/converter/network.ts';
import { converted } from '../helpers/convert.ts';

function convert(lines: string[]): { rules: ConvertedRule[]; exceptions: ModifierException[] } {
  const rules: ConvertedRule[] = [];
  const exceptions: ModifierException[] = [];
  for (const line of lines) {
    const result = converted(line);
    rules.push(...result.rules);
    exceptions.push(...result.modifierExceptions);
  }
  return { rules, exceptions };
}

/** Правила целиком — когда важна не только область действия, но и действие. */
function applyRules(lines: string[]): DnrRuleDraft[] {
  const { rules, exceptions } = convert(lines);
  return applyModifierExceptions(rules, exceptions).map((r) => r.rule);
}

function apply(lines: string[]): DnrCondition[] {
  const { rules, exceptions } = convert(lines);
  return applyModifierExceptions(rules, exceptions).map((r) => r.rule.condition);
}

describe('исключения модификаторов', () => {
  it('@@||host^ удаляет модификатор этого хоста и сужает общий', () => {
    expect(
      apply(['||tracker.com^$cookie', '$removeparam=tduid', '@@||tracker.com^$cookie']),
    ).toEqual([{ resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest'] }]);
    expect(apply(['$removeparam=tduid', '@@||shop.com^$removeparam=tduid'])).toEqual([
      {
        resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest'],
        excludedRequestDomains: ['shop.com'],
      },
    ]);
  });

  it('значение исключения должно совпадать с модификатором правила', () => {
    expect(apply(['$removeparam=a', '@@||x.com^$removeparam=b'])).toEqual([
      { resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest'] },
    ]);
  });

  it('путь в исключении $redirect сравнивается точно, другие заглушки хоста не трогает', () => {
    // Сравнивается правило целиком: у подмены и у запасной блокировки условие одинаковое,
    // поэтому одно условие не отличит «подмена отменена» от «подмена осталась».
    expect(
      applyRules([
        '||cdn.com/ima3.js$script,redirect=noopjs',
        '||cdn.com/other.js$script,redirect=noopjs',
        '@@||cdn.com/other.js$redirect',
      ]),
    ).toEqual([
      expect.objectContaining({
        action: { type: 'redirect', redirect: { extensionPath: '/war/noop.js' } },
      }),
      expect.objectContaining({ action: { type: 'block' } }),
    ]);
  });

  it('исключение для другого хоста правило не трогает', () => {
    expect(apply(['||ads.com/x.js$script,redirect=noopjs', '@@||other.com^$redirect'])).toEqual([
      { urlFilter: '||ads.com/x.js', resourceTypes: ['script'] },
    ]);
  });

  it('$domain= исключения сужает правило по страницам', () => {
    expect(
      apply([
        '||ga.com/a.js$script,redirect=noopjs,domain=a.com|b.com',
        '@@||ga.com/a.js$redirect-rule,domain=b.com',
      ]),
    ).toEqual([
      // На b.com подмены нет, остаётся блокировка ($redirect = блокировка + подмена).
      { urlFilter: '||ga.com/a.js', initiatorDomains: ['a.com'], resourceTypes: ['script'] },
      {
        urlFilter: '||ga.com/a.js',
        initiatorDomains: ['a.com', 'b.com'],
        resourceTypes: ['script'],
      },
    ]);
    expect(
      apply(['||ga.com/a.js$script,redirect=noopjs', '@@*$redirect-rule,domain=site.com']),
    ).toEqual([
      {
        urlFilter: '||ga.com/a.js',
        resourceTypes: ['script'],
        excludedInitiatorDomains: ['site.com'],
      },
      { urlFilter: '||ga.com/a.js', resourceTypes: ['script'] },
    ]);
  });

  it('для документа домен исключения — requestDomains', () => {
    expect(
      apply(["$csp=worker-src 'none',domain=a.com|b.com", "@@$csp=worker-src 'none',domain=b.com"]),
    ).toEqual([
      { resourceTypes: ['main_frame'], requestDomains: ['a.com'] },
      { initiatorDomains: ['a.com'], resourceTypes: ['sub_frame'] },
    ]);
  });

  it('исключение для xhr не трогает правило только для скриптов', () => {
    expect(
      apply(['||a.com/x.js$script,redirect=noopjs', '@@*$xhr,redirect-rule,domain=site.com']),
    ).toEqual([{ urlFilter: '||a.com/x.js', resourceTypes: ['script'] }]);
  });

  it('исключение с шаблоном без хоста действует на правила с тем же шаблоном', () => {
    expect(
      applyRules(['/prebid.js$script,redirect=noopjs', '@@/prebid.js$redirect']).map(
        (rule) => rule.action.type,
      ),
    ).toEqual(['block']);
  });

  it('@@…$redirect отменяет подмену, но не блокировку', () => {
    const { rules, exceptions } = convert([
      '||a.com/x.js$script,redirect=noopjs',
      '@@||a.com/x.js$redirect',
    ]);
    expect(applyModifierExceptions(rules, exceptions).map((r) => r.rule)).toEqual([
      {
        priority: 1,
        action: { type: 'block' },
        condition: { urlFilter: '||a.com/x.js', resourceTypes: ['script'] },
      },
    ]);
  });

  it('общее исключение без шаблона и доменов снимает модификатор полностью', () => {
    expect(apply(["||a.com^$csp=script-src 'none'", '@@$csp'])).toEqual([]);
  });
});
