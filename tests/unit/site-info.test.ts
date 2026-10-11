import { describe, expect, it } from 'vitest';
import {
  addClosedPopup,
  closedPopupsOf,
  MAX_CLOSED_POPUPS,
  normalizeClosedPopups,
  type ClosedPopup,
} from '../../src/shared/site-info.ts';

const entry = (host: string, tabId = 1, source = 'site.com'): ClosedPopup => ({
  tabId,
  source,
  host,
});

describe('журнал закрытых окон', () => {
  it('окна вкладки на том же сайте: хост и сколько раз, частые — выше', () => {
    const log = [
      entry('b.example'),
      entry('a.example'),
      entry('b.example'),
      entry('other.example', 2),
      // Та же вкладка, но раньше была на другом сайте.
      entry('old.example', 1, 'previous.com'),
    ];
    expect(closedPopupsOf(log, 1, 'site.com')).toEqual([
      { host: 'b.example', count: 2 },
      { host: 'a.example', count: 1 },
    ]);
    expect(closedPopupsOf(log, 3, 'site.com')).toEqual([]);
  });

  it('хранит не больше предела: старые записи вытесняются', () => {
    let log: ClosedPopup[] = [];
    for (let i = 0; i < MAX_CLOSED_POPUPS + 5; i++)
      log = addClosedPopup(log, entry(`h${i}.example`));
    expect(log).toHaveLength(MAX_CLOSED_POPUPS);
    expect(log[0]?.host).toBe('h5.example');
    expect(log.at(-1)?.host).toBe(`h${MAX_CLOSED_POPUPS + 4}.example`);
  });

  it('повреждённые данные хранилища отбрасываются', () => {
    expect(normalizeClosedPopups(undefined)).toEqual([]);
    expect(normalizeClosedPopups('x')).toEqual([]);
    expect(
      normalizeClosedPopups([entry('a.example'), null, { tabId: '1', source: 's', host: 'h' }, 5]),
    ).toEqual([entry('a.example')]);
  });
});
