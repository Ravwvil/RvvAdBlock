import { describe, expect, it } from 'vitest';
import {
  addHostPairs,
  MAX_HOST_PAIRS,
  normalizeHostPairs,
  type HostPairs,
} from '../../src/shared/host-pairs.ts';

describe('запомненные хосты', () => {
  it('добавляются только новые пары; без новых список остаётся тем же объектом', () => {
    const known: HostPairs = [['a.*', 'a.com']];
    expect(addHostPairs(known, [['a.*', 'a.com']])).toBe(known);
    expect(
      addHostPairs(known, [
        ['a.*', 'a.com'],
        ['a.*', 'a.net'],
      ]),
    ).toEqual([
      ['a.*', 'a.com'],
      ['a.*', 'a.net'],
    ]);
  });

  it('при переполнении вытесняются самые старые', () => {
    const full: HostPairs = Array.from({ length: MAX_HOST_PAIRS }, (_, i) => ['s.*', `s.t${i}`]);
    const next = addHostPairs(full, [['s.*', 's.new']]);
    expect(next).toHaveLength(MAX_HOST_PAIRS);
    expect(next[0]).toEqual(['s.*', 's.t1']);
    expect(next.at(-1)).toEqual(['s.*', 's.new']);
  });

  it('повреждённые данные из хранилища отбрасываются', () => {
    expect(normalizeHostPairs(undefined)).toEqual([]);
    expect(normalizeHostPairs('x')).toEqual([]);
    expect(normalizeHostPairs([['a.*', 'a.com'], ['a.*'], [1, 2], 'x', null])).toEqual([
      ['a.*', 'a.com'],
    ]);
  });
});
