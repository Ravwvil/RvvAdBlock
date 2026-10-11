import { describe, expect, it } from 'vitest';
import { extractYoutubeRules, isYoutubeScriptlet } from '../../scripts/lib/youtube-rules.ts';

describe('правила uBO для YouTube', () => {
  it.each([
    'www.youtube.com##+js(nano-stb, [native code], 17000, 0.001)',
    'youtube.com##+js(json-prune, entries.[-].command.reelWatchEndpoint.adClientParams.isAd)',
    'm.youtube.com,youtube-nocookie.com##+js(set, playerResponse.adPlacements, undefined)',
    'www.youtube.com#@#+js(rmnt, script, x)',
  ])('scriptlet для YouTube: %s', (line) => {
    expect(isYoutubeScriptlet(line)).toBe(true);
  });

  it.each([
    'kissasian.*>>,~google.com,~youtube.com##+js(nowoif)',
    'youtubetomp3.*##+js(nowoif)',
    'www.youtube.com##ytd-ad-slot-renderer',
    '||youtube.com/youtubei/v1/get_watch?$xhr,1p,replace=/"adSlots"/"no_ads"/',
    '! www.youtube.com##+js(set, x, false)',
    '! m.youtube.com,www.youtube.com##+js(set, x, false)',
  ])('не он: %s', (line) => {
    expect(isYoutubeScriptlet(line)).toBe(false);
  });

  it('учитывает только ветви !#if для Chromium MV3', () => {
    const text = [
      '!#if env_firefox',
      'youtube.com##+js(json-prune, a)',
      '!#else',
      'youtube.com##+js(json-prune, b)',
      '!#endif',
    ].join('\n');
    expect(extractYoutubeRules(text)).toEqual(['youtube.com##+js(json-prune, b)']);
  });
});
