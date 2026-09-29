import { describe, expect, it } from 'vitest';
import { pruneAds } from '../../../src/youtube/prune.ts';

const playerResponse = () => ({
  videoDetails: { videoId: 'abc' },
  streamingData: { formats: [] },
  adPlacements: [{ adPlacementRenderer: {} }],
  adSlots: [{ adSlotRenderer: {} }],
  playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
});

describe('pruneAds', () => {
  it('удаляет рекламные поля из ответа плеера и не трогает остальное', () => {
    const response = playerResponse();
    expect(pruneAds(response)).toBe(true);
    expect(response).toEqual({ videoDetails: { videoId: 'abc' }, streamingData: { formats: [] } });
  });

  it('обрабатывает обёртку с playerResponse (/next)', () => {
    const wrapper = { playerResponse: playerResponse(), response: { contents: {} } };
    expect(pruneAds(wrapper)).toBe(true);
    expect(wrapper.playerResponse).not.toHaveProperty('adPlacements');
    expect(wrapper.playerResponse).not.toHaveProperty('playerAds');
    expect(wrapper.response).toEqual({ contents: {} });
  });

  it('обрабатывает массив частей ответа (/get_watch)', () => {
    const parts = [{ playerResponse: playerResponse() }, { response: {} }, 'x', null];
    expect(pruneAds(parts)).toBe(true);
    expect(parts[0]).toEqual({
      playerResponse: { videoDetails: { videoId: 'abc' }, streamingData: { formats: [] } },
    });
  });

  it('убирает рекламные ролики из ленты Shorts на месте', () => {
    const reel = (id: string, isAd?: boolean) => ({
      id,
      command: { reelWatchEndpoint: isAd === undefined ? {} : { adClientParams: { isAd } } },
    });
    const entries = [reel('v1'), reel('ad', true), reel('v2', false), reel('v3')];
    const response = { entries };
    expect(pruneAds(response)).toBe(true);
    expect(response.entries).toBe(entries);
    expect(entries.map((e) => e.id)).toEqual(['v1', 'v2', 'v3']);
  });

  it.each([null, undefined, 42, 'adPlacements', [], {}, { videoDetails: {} }, { entries: [1] }])(
    'ничего не меняет в данных без рекламы: %j',
    (value) => {
      const before = JSON.stringify(value);
      expect(pruneAds(value)).toBe(false);
      expect(JSON.stringify(value)).toBe(before);
    },
  );
});
