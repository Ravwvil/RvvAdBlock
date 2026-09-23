import { describe, expect, it } from 'vitest';
import type { DnrRule } from '../../../src/converter/dnr-types.ts';
import { checkStaticLimits } from '../../../src/converter/limits.ts';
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

  it('падает, если все rulesets вместе превышают гарантированный минимум правил', () => {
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
});
