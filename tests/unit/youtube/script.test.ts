import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import { YOUTUBE_DOMAINS, youtubeScript } from '../../../src/shared/youtube.ts';

const settings = (patch: Partial<Settings> = {}): Settings => ({
  ...defaultSettings(),
  mode: 'all',
  ...patch,
});

describe('youtubeScript', () => {
  it('в обычной сборке — только домены YouTube', () => {
    expect(YOUTUBE_DOMAINS).toEqual(['youtube.com', 'youtube-nocookie.com']);
  });

  it('по умолчанию скрипт включён для всех доменов YouTube и их поддоменов', () => {
    expect(youtubeScript(settings())).toMatchObject({
      matches: ['*://*.youtube-nocookie.com/*', '*://*.youtube.com/*'],
      excludeMatches: [],
      world: 'MAIN',
      runAt: 'document_start',
      allFrames: true,
    });
  });

  it('не нужен, если выключена защита или настройка', () => {
    expect(youtubeScript(settings({ enabled: false }))).toBeNull();
    expect(youtubeScript(settings({ youtubeAds: false }))).toBeNull();
  });

  it('домен целиком в белом списке — исключается из matches', () => {
    expect(youtubeScript(settings({ allowlist: ['youtube.com'] }))).toMatchObject({
      matches: ['*://*.youtube-nocookie.com/*'],
      excludeMatches: [],
    });
    expect(
      youtubeScript(settings({ allowlist: ['youtube-nocookie.com', 'youtube.com'] })),
    ).toBeNull();
  });

  it('поддомен в белом списке — в excludeMatches; посторонние записи не влияют', () => {
    expect(
      youtubeScript(settings({ allowlist: ['m.youtube.com', 'notyoutube.com', 'example.org'] })),
    ).toMatchObject({
      matches: ['*://*.youtube-nocookie.com/*', '*://*.youtube.com/*'],
      excludeMatches: ['*://*.m.youtube.com/*'],
    });
  });
});
