import { describe, expect, it } from 'vitest';
import { boostedDelay, PENALTY_DELAY_MS } from '../../../src/youtube/guards.ts';
import {
  isPlayerDataUrl,
  isReelUrl,
  renameAdKeys,
  rewriterFor,
} from '../../../src/youtube/network.ts';

describe('адреса с данными плеера', () => {
  it.each([
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    '/youtubei/v1/player',
    'https://www.youtube.com/youtubei/v1/get_watch?prettyPrint=false',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/watch?v=abc&pbj=1',
  ])('%s', (url) => {
    expect(isPlayerDataUrl(url)).toBe(true);
  });

  it.each([
    'https://www.youtube.com/youtubei/v1/next?prettyPrint=false',
    'https://www.youtube.com/youtubei/v1/browse',
    'https://www.youtube.com/s/player/abc/player_ias.vflset/ru_RU/base.js',
    'https://www.youtube.com/api/stats/playback?docid=x',
  ])('не трогаем: %s', (url) => {
    expect(isPlayerDataUrl(url)).toBe(false);
  });

  it('лента Shorts', () => {
    expect(isReelUrl('/youtubei/v1/reel/reel_watch_sequence?prettyPrint=false')).toBe(true);
    expect(isReelUrl('/youtubei/v1/reel/reel_item_watch')).toBe(false);
  });
});

describe('renameAdKeys', () => {
  it('сохраняет значения с тем же текстом и пробелы между ключом и двоеточием', () => {
    const text = '{"note":"adPlacements","items":["adSlots"],"adSlots" \n : []}';
    expect(renameAdKeys(text)).toBe('{"note":"adPlacements","items":["adSlots"],"no_ads" \n : []}');
  });

  it('переименовывает рекламные ключи и не трогает строки и остальные поля', () => {
    const text = JSON.stringify({
      adPlacements: [{ a: 1 }],
      adSlots: [],
      playerAds: [],
      note: 'поле "adPlacements" в тексте',
    });
    const renamed = renameAdKeys(text);
    const parsed = JSON.parse(renamed) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty('adPlacements');
    expect(parsed).not.toHaveProperty('adSlots');
    expect(parsed).toHaveProperty('playerAds');
    expect(parsed.note).toBe('поле "adPlacements" в тексте');
  });

  it('лента Shorts правится через разбор JSON, остальные адреса не трогаются', () => {
    const reels = JSON.stringify({
      entries: [
        { id: 'v1' },
        { id: 'ad', command: { reelWatchEndpoint: { adClientParams: { isAd: true } } } },
      ],
    });
    const rewrite = rewriterFor('/youtubei/v1/reel/reel_watch_sequence');
    expect(JSON.parse(rewrite?.(reels) ?? '')).toEqual({ entries: [{ id: 'v1' }] });
    expect(rewrite?.('не JSON')).toBe('не JSON');
    expect(rewriterFor('/youtubei/v1/next')).toBeNull();
  });

  it('m.youtube.com: из ответа /get_watch убираются и рекламные поля, и рекламные карточки', () => {
    const watch = JSON.stringify([
      { playerResponse: { adPlacements: [] } },
      { response: { itemSectionRenderer: { contents: [{ adSlotRenderer: {} }, { id: 1 }] } } },
    ]);
    const rewrite = rewriterFor('/youtubei/v1/get_watch?prettyPrint=false', true);
    expect(JSON.parse(rewrite?.(watch) ?? '')).toEqual([
      { playerResponse: { no_ads: [] } },
      { response: { itemSectionRenderer: { contents: [{ id: 1 }] } } },
    ]);
    // Без флага (www и XHR) карточки остаются: правило uBO только для fetch на m.youtube.com.
    expect(rewriterFor('/youtubei/v1/get_watch?prettyPrint=false')?.(watch)).toContain(
      'adSlotRenderer',
    );
  });
});

describe('boostedDelay', () => {
  const bound = (() => undefined).bind(null);

  it('штрафной таймер 17 с со связанной функцией — 17 мс', () => {
    expect(boostedDelay(bound, PENALTY_DELAY_MS)).toBe(17);
  });

  it('обычные таймеры не меняются', () => {
    expect(boostedDelay(bound, 1000)).toBeNull();
    expect(boostedDelay(() => undefined, PENALTY_DELAY_MS)).toBeNull();
    expect(boostedDelay(undefined, PENALTY_DELAY_MS)).toBeNull();
  });
});
