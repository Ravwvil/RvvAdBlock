import { describe, expect, it, vi } from 'vitest';
import { watchAction } from '../../src/content/action.ts';

const page = (prerendering: boolean) => ({
  doc: Object.assign(new EventTarget(), { prerendering }),
  win: new EventTarget(),
  refresh: vi.fn<() => void>(),
});

const pageshow = (persisted: boolean): Event => Object.assign(new Event('pageshow'), { persisted });

describe('watchAction: когда content script просит обновить значок вкладки', () => {
  it('now: запрос сразу', () => {
    const { doc, win, refresh } = page(false);
    watchAction(true, refresh, doc, win);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('без now при обычной загрузке запроса нет (значок обновит запрос косметики)', () => {
    const { doc, win, refresh } = page(false);
    watchAction(false, refresh, doc, win);
    win.dispatchEvent(pageshow(false));
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'страница, загруженная заранее (now: %s): запрос — когда она показана, один раз',
    (now) => {
      const { doc, win, refresh } = page(true);
      watchAction(now, refresh, doc, win);
      expect(refresh).not.toHaveBeenCalled();
      doc.dispatchEvent(new Event('prerenderingchange'));
      doc.dispatchEvent(new Event('prerenderingchange'));
      expect(refresh).toHaveBeenCalledTimes(1);
    },
  );

  it('страница из кэша переходов «назад/вперёд»: запрос при каждом возврате', () => {
    const { doc, win, refresh } = page(false);
    watchAction(false, refresh, doc, win);
    win.dispatchEvent(pageshow(true));
    win.dispatchEvent(pageshow(true));
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});
