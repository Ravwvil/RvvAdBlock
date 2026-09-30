import { describe, expect, it } from 'vitest';
import { BadfilterIndex } from '../../../src/converter/badfilter.ts';
import { collectBadfilters, compileList } from '../../../src/converter/compile.ts';

const index = (...lines: string[]): BadfilterIndex => {
  const result = new BadfilterIndex();
  for (const line of lines) result.add(line);
  return result;
};

describe('$badfilter', () => {
  it('отменяет такой же фильтр; порядок и регистр модификаторов не важны', () => {
    const bad = index('||a.com^$Script,third-party,badfilter');
    expect(bad.resolve('||a.com^$third-party,script')).toEqual({ cancel: true });
    expect(bad.resolve('||a.com^$script')).toBeNull();
    expect(bad.resolve('||b.com^$third-party,script')).toBeNull();
  });

  it('частичная отмена: из $domain= убираются домены из $badfilter', () => {
    const bad = index('/ad.js$script,domain=b.com,badfilter');
    expect(bad.resolve('/ad.js$script,domain=a.com|b.com|c.com')).toEqual({
      rewrite: '/ad.js$script,domain=a.com|c.com',
    });
  });

  it('если положительных доменов не осталось — фильтр отменяется целиком', () => {
    const bad = index('/ad.js$domain=a.com,badfilter');
    expect(bad.resolve('/ad.js$domain=a.com|~sub.a.com')).toEqual({ cancel: true });
  });

  it('сам $badfilter не отменяет ни себя, ни фильтр без общего ключа', () => {
    const bad = index('||a.com^$badfilter');
    expect(bad.resolve('||a.com^$badfilter')).toBeNull();
    expect(bad.size).toBe(1);
    expect(index('||a.com^').size).toBe(0);
  });

  it('действует между списками при сборке', () => {
    const bad = new BadfilterIndex();
    collectBadfilters('! other list\n||quantcast.com^$badfilter', bad);
    const { stats, network } = compileList('||quantcast.com^\n||other.com^', { badfilters: bad });
    expect(stats.network.skipped).toEqual({ 'badfilter-cancelled': 1 });
    expect(network).toHaveLength(1);
  });
});
