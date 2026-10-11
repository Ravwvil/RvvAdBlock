import { describe, expect, it } from 'vitest';
import { blockedBreakdown, countBlocked } from '../../src/ui/blocked-count.ts';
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

describe('blockedBreakdown', () => {
  it('разбивка по спискам: по убыванию, при равенстве — в порядке списков', () => {
    const matched = [
      match('easyprivacy', 1),
      match('easyprivacy', 2),
      match('easylist', 1),
      match('easylist', 2),
      match('_dynamic', 1000),
      match('_dynamic', 1001),
      match('_dynamic', 1002),
    ];
    expect(blockedBreakdown(matched, meta)).toEqual({
      total: 7,
      lists: [
        { id: '_dynamic', count: 3 },
        { id: 'easylist', count: 2 },
        { id: 'easyprivacy', count: 2 },
      ],
    });
  });

  it('исключения, модификаторы и неизвестные rulesets в разбивку не попадают', () => {
    const matched = [
      match('easylist', 101),
      match('easyprivacy', 51),
      match('_dynamic', 1),
      match('_dynamic', 1005),
      match('unknown', 1),
      match('easyprivacy', 50),
    ];
    expect(blockedBreakdown(matched, meta)).toEqual({
      total: 1,
      lists: [{ id: 'easyprivacy', count: 1 }],
    });
  });

  it('ничего не заблокировано — пустая разбивка', () => {
    expect(blockedBreakdown([], meta)).toEqual({ total: 0, lists: [] });
  });
});
