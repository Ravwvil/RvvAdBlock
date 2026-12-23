import { describe, expect, it } from 'vitest';
import type { FilterListId } from '../../src/shared/filter-lists.ts';
import { listsAge, STALE_AFTER_DAYS } from '../../src/shared/filters-age.ts';

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse('2026-09-30T20:00:00.000Z');

const list = (id: FilterListId, downloadedAt: string) => ({ id, downloadedAt });
const LISTS = [
  list('easylist', '2026-09-30T20:00:00.000Z'),
  list('ruadlist', '2026-10-05T08:00:00.000Z'),
  list('ublock', '2026-09-20T00:00:00.000Z'),
];

describe('listsAge', () => {
  it('у собственного списка нет даты загрузки, даже если включён только он', () => {
    const custom = { id: 'rvvadblock', downloadedAt: null } as const;
    expect(listsAge([custom], ['rvvadblock'], BASE)).toBeNull();
    expect(listsAge([...LISTS, custom], ['easylist', 'rvvadblock'], BASE)?.downloadedAt).toBe(BASE);
  });

  it('считает полные сутки с загрузки списка', () => {
    const at = (ms: number) => listsAge(LISTS, ['easylist'], BASE + ms)?.days;
    expect(at(0)).toBe(0);
    expect(at(DAY - 1)).toBe(0);
    expect(at(DAY)).toBe(1);
    expect(at(11 * DAY + 5000)).toBe(11);
  });

  it('берёт самый старый из включённых списков; выключенные не учитываются', () => {
    const now = Date.parse('2026-10-06T08:00:00.000Z');
    expect(listsAge(LISTS, ['easylist', 'ruadlist'], now)).toEqual({
      downloadedAt: BASE,
      days: 5,
      stale: false,
    });
    expect(listsAge(LISTS, ['ruadlist'], now)?.days).toBe(1);
    expect(listsAge(LISTS, ['easylist', 'ruadlist', 'ublock'], now)?.days).toBe(16);
  });

  it(`списки устаревают через ${STALE_AFTER_DAYS} суток`, () => {
    const stale = (days: number) => listsAge(LISTS, ['easylist'], BASE + days * DAY)?.stale;
    expect(stale(STALE_AFTER_DAYS - 1)).toBe(false);
    expect(stale(STALE_AFTER_DAYS)).toBe(true);
    expect(stale(300)).toBe(true);
  });

  it('часы отстают от даты загрузки — возраст 0, а не отрицательный', () => {
    expect(listsAge(LISTS, ['easylist'], BASE - 3 * DAY)).toMatchObject({ days: 0, stale: false });
  });

  it('null, если включённых списков нет или дату не разобрать', () => {
    expect(listsAge(LISTS, [], BASE)).toBeNull();
    expect(listsAge([list('easylist', 'не дата')], ['easylist'], BASE)).toBeNull();
    // Нечитаемая дата одного списка не мешает остальным.
    expect(listsAge([...LISTS, list('adguardru', '')], ['adguardru', 'ruadlist'], BASE)?.days).toBe(
      0,
    );
  });
});
