import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import {
  uncoveredYoutubeDomains,
  YOUTUBE_DOMAINS,
  youtubeScript,
} from '../../../src/shared/youtube.ts';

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

describe('uncoveredYoutubeDomains: плеер YouTube на странице, а скрипт в нём не работает', () => {
  const selected = (patch: Partial<Settings> = {}): Settings =>
    settings({ mode: 'selected', sites: ['anime.example'], ...patch });
  const FRAMES = ['anime.example', 'www.youtube.com', 'ads.example'];

  it('режим «selected», youtube.com не включён — его и нужно включить', () => {
    expect(uncoveredYoutubeDomains(selected(), FRAMES)).toEqual(['youtube.com']);
  });

  it('совпадает с тем, где скрипт зарегистрирован', () => {
    // Скрипт есть только на music.youtube.com — плеер на www.youtube.com им не покрыт.
    const music = selected({ sites: ['anime.example', 'music.youtube.com'] });
    expect(youtubeScript(music)?.matches).toEqual(['*://*.music.youtube.com/*']);
    expect(uncoveredYoutubeDomains(music, FRAMES)).toEqual(['youtube.com']);
    expect(uncoveredYoutubeDomains(music, ['music.youtube.com'])).toEqual([]);
    // Включён youtube.com — покрыты все его поддомены.
    const all = selected({ sites: ['anime.example', 'youtube.com'] });
    expect(uncoveredYoutubeDomains(all, [...FRAMES, 'music.youtube.com'])).toEqual([]);
  });

  it('оба домена плеера, без повторов и по алфавиту', () => {
    const frames = ['www.youtube.com', 'www.youtube-nocookie.com', 'm.youtube.com', 'youtube.com'];
    expect(uncoveredYoutubeDomains(selected(), frames)).toEqual([
      'youtube-nocookie.com',
      'youtube.com',
    ]);
    const half = selected({ sites: ['youtube.com'] });
    expect(uncoveredYoutubeDomains(half, frames)).toEqual(['youtube-nocookie.com']);
  });

  it('похожие хосты и страницы без плеера не считаются', () => {
    expect(
      uncoveredYoutubeDomains(selected(), ['notyoutube.com', 'youtube.com.evil.example']),
    ).toEqual([]);
    expect(uncoveredYoutubeDomains(selected(), ['anime.example'])).toEqual([]);
    expect(uncoveredYoutubeDomains(selected(), [])).toEqual([]);
  });

  it.each<[string, Partial<Settings>]>([
    ['режим «all»: скрипт и так работает во встроенном плеере', { mode: 'all' }],
    ['расширение выключено', { enabled: false }],
    ['выключена настройка YouTube', { youtubeAds: false }],
  ])('%s — подсказки нет', (_name, patch) => {
    expect(uncoveredYoutubeDomains(selected(patch), FRAMES)).toEqual([]);
  });
});
