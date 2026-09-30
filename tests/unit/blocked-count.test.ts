import { describe, expect, it } from 'vitest';
import { countBlocked } from '../../src/ui/blocked-count.ts';
import type { FiltersMeta } from '../../src/shared/filters-meta.ts';

const meta = {
  lists: [
    { id: 'easylist', blockMaxId: 100 },
    { id: 'easyprivacy', blockMaxId: 50 },
  ],
} as unknown as FiltersMeta;

const match = (
  rulesetId: string,
  ruleId: number,
): chrome.declarativeNetRequest.MatchedRuleInfo => ({
  rule: { rulesetId, ruleId },
  tabId: 1,
  timeStamp: 0,
});

describe('countBlocked', () => {
  // Граница blockMaxId включает и подмену на заглушку ($redirect): такие правила идут первыми.
  it('считает только блокирующие правила статических rulesets', () => {
    expect(
      countBlocked(
        [
          match('easylist', 1),
          match('easylist', 100),
          match('easylist', 101), // исключение @@
          match('easyprivacy', 7),
          match('easyprivacy', 51), // исключение @@
          match('_dynamic', 1), // белый список
          match('unknown', 1),
        ],
        meta,
      ),
    ).toBe(3);
  });
});
