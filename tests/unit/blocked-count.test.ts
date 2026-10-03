import { describe, expect, it } from 'vitest';
import { countBlocked } from '../../src/ui/blocked-count.ts';
import type { FiltersMeta } from '../../src/shared/filters-meta.ts';

const meta = {
  lists: [
    { id: 'easylist', blockMaxId: 100 },
    { id: 'easyprivacy', blockMaxId: 50 },
  ],
  entityRules: { firstId: 1000, blockMaxId: 1004 },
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
  it('считает только блокирующие правила', () => {
    expect(
      countBlocked(
        [
          match('easylist', 1),
          match('easylist', 100),
          match('easylist', 101), // исключение @@
          match('easyprivacy', 7),
          match('easyprivacy', 51), // исключение @@
          match('_dynamic', 1), // правило области действия защиты
          match('_dynamic', 1000), // блокирующее правило для entity-домена
          match('_dynamic', 1004),
          match('_dynamic', 1005), // исключение или модификатор для entity-домена
          match('unknown', 1),
        ],
        meta,
      ),
    ).toBe(5);
  });

  it('без блокирующих шаблонов динамические правила не считаются', () => {
    const none = { ...meta, entityRules: { firstId: 1000, blockMaxId: 999 } };
    expect(countBlocked([match('_dynamic', 1000), match('easylist', 1)], none)).toBe(1);
  });
});
