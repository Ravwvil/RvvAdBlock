import { describe, expect, it } from 'vitest';
import type { DnrRule } from '../../../src/converter/dnr-types.ts';
import { checkStaticLimits, manifestEnabled } from '../../../src/converter/limits.ts';
import {
  GUARANTEED_MINIMUM_STATIC_RULES,
  MAX_NUMBER_OF_REGEX_RULES,
} from '../../../src/shared/dnr-limits.ts';

const block = (
  id: number,
  condition: DnrRule['condition'] = { urlFilter: `/ad${id}` },
): DnrRule => ({
  id,
  priority: 1,
  action: { type: 'block' },
  condition,
});

const many = (count: number, make: (id: number) => DnrRule = block): DnrRule[] =>
  Array.from({ length: count }, (_, i) => make(i + 1));

describe('checkStaticLimits', () => {
  it('в пределах лимитов — без ошибок, с отчётом об использовании', () => {
    const result = checkStaticLimits([{ id: 'a', rules: many(10) }]);
    expect(result.errors).toEqual([]);
    expect(result.usage.find((u) => u.name === 'GUARANTEED_MINIMUM_STATIC_RULES')).toEqual({
      name: 'GUARANTEED_MINIMUM_STATIC_RULES',
      used: 10,
      limit: GUARANTEED_MINIMUM_STATIC_RULES,
    });
  });

  it('rulesets, выключенные в манифесте, в гарантированный минимум не входят', () => {
    const half = Math.ceil(GUARANTEED_MINIMUM_STATIC_RULES / 2) + 1;
    const { errors, usage } = checkStaticLimits([
      { id: 'a', rules: many(half) },
      { id: 'b', rules: many(half), enabled: false },
    ]);
    expect(errors).toEqual([]);
    expect(usage.find((u) => u.name === 'GUARANTEED_MINIMUM_STATIC_RULES')?.used).toBe(half);
  });

  it('падает, если включённые rulesets вместе превышают гарантированный минимум правил', () => {
    const half = Math.ceil(GUARANTEED_MINIMUM_STATIC_RULES / 2) + 1;
    const { errors } = checkStaticLimits([
      { id: 'a', rules: many(half) },
      { id: 'b', rules: many(half) },
    ]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/GUARANTEED_MINIMUM_STATIC_RULES/);
  });

  it('падает при превышении лимита regex-правил', () => {
    const rules = many(MAX_NUMBER_OF_REGEX_RULES + 1, (id) =>
      block(id, { regexFilter: `ad${id}` }),
    );
    const { errors } = checkStaticLimits([{ id: 'a', rules }]);
    expect(errors.some((e) => e.includes('MAX_NUMBER_OF_REGEX_RULES'))).toBe(true);
  });

  it('падает при превышении числа rulesets', () => {
    const rulesets = Array.from({ length: 101 }, (_, i) => ({ id: `r${i}`, rules: many(1) }));
    const { errors } = checkStaticLimits(rulesets);
    expect(errors.some((e) => e.includes('MAX_NUMBER_OF_STATIC_RULESETS'))).toBe(true);
  });

  it('находит структурные ошибки правил', () => {
    const { errors } = checkStaticLimits([
      {
        id: 'bad',
        rules: [
          block(1),
          block(1),
          block(2, { urlFilter: '||*.x.com^' }),
          block(3, { urlFilter: '||пример.рф^' }),
          block(4, { requestDomains: ['Example.com'] }),
          {
            id: 5,
            priority: 1,
            action: { type: 'allowAllRequests' },
            condition: { urlFilter: 'x' },
          },
          block(6, { urlFilter: 'x', regexFilter: 'y' }),
        ],
      },
    ]);
    expect(errors.join('\n')).toMatch(/повторяется id 1/);
    expect(errors.join('\n')).toMatch(/начинается с \|\|\*/);
    expect(errors.join('\n')).toMatch(/видимых ASCII/);
    expect(errors.join('\n')).toMatch(/нижнем регистре/);
    expect(errors.join('\n')).toMatch(/allowAllRequests/);
    expect(errors.join('\n')).toMatch(/одновременно/);
  });

  it('проверяет redirect и modifyHeaders', () => {
    const rule = (id: number, action: DnrRule['action']): DnrRule => ({
      id,
      priority: 2,
      action,
      condition: { urlFilter: `/x${id}` },
    });
    const { errors } = checkStaticLimits([
      {
        id: 'bad',
        rules: [
          rule(1, { type: 'redirect', redirect: { extensionPath: 'noop.js' } }),
          rule(2, { type: 'redirect', redirect: {} }),
          rule(3, { type: 'modifyHeaders' }),
          rule(4, {
            type: 'modifyHeaders',
            requestHeaders: [{ header: 'cookie', operation: 'append', value: 'a=1' }],
          }),
          rule(5, {
            type: 'modifyHeaders',
            responseHeaders: [{ header: 'Set-Cookie', operation: 'remove', value: 'x' }],
          }),
          rule(6, { type: 'redirect', redirect: { extensionPath: '/war/noop.js' } }),
        ],
      },
    ]);
    const text = errors.join('\n');
    expect(text).toMatch(/правило 1: extensionPath должен начинаться с «\/»/);
    expect(text).toMatch(/правило 2: redirect должен задавать ровно одно/);
    expect(text).toMatch(/правило 3: modifyHeaders без заголовков/);
    expect(text).toMatch(/правило 4: append для заголовка запроса/);
    expect(text).toMatch(/правило 5: заголовок «Set-Cookie»/);
    expect(text).toMatch(/правило 5: value нужен/);
    expect(text).not.toMatch(/правило 6/);
  });
});

describe('manifestEnabled', () => {
  const list = (id: string, ruleCount: number, wanted = true) => ({ id, ruleCount, wanted });

  it('берёт списки по порядку, пока помещаются; не поместившийся пропускает', () => {
    const enabled = manifestEnabled(
      [
        list('a', 12),
        list('b', 10),
        list('c', 9),
        list('d', 8),
        list('off', 1, false),
        list('e', 3),
      ],
      30,
    );
    // a + b = 22; c (+9 = 31) не помещается, d (+8 = 30) — ровно, e (+3) — уже нет.
    expect([...enabled]).toEqual(['a', 'b', 'd']);
  });

  it('по умолчанию бюджет — гарантированный минимум Chrome', () => {
    const enabled = manifestEnabled([list('a', GUARANTEED_MINIMUM_STATIC_RULES), list('b', 1)]);
    expect([...enabled]).toEqual(['a']);
  });
});
