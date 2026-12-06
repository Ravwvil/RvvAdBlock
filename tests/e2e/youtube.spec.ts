// Скрипт для YouTube — на локальной имитации страниц ролика.
// Сборка e2e добавляет youtube.localhost к доменам YouTube, а www.youtube.localhost — к хостам
// основного сайта, где работают приёмы против блокировки плеера (см. scripts/build.ts).
import type { Frame, Page } from '@playwright/test';
import type { TestServer } from './helpers/server.ts';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';

interface PlayerDataResult {
  initial: string[];
  initialVideo: string;
  jsonParse: string[];
  fetchJson: string[];
  fetchText: string[];
  xhrJson: string[];
  xhrText: string[];
  reels: string[];
}

const ALL_ADS = ['adPlacements', 'adSlots', 'playerAds'];

/**
 * m., music., встроенный плеер: рекламные поля убирает разбор JSON. В ответах по сети playerAds
 * остаётся (как в правилах uBO), а если ответ потом проходит JSON.parse — убирается и оно.
 */
const PRUNED: PlayerDataResult = {
  initial: [],
  initialVideo: 'test-video',
  jsonParse: [],
  fetchJson: ['playerAds'],
  fetchText: [],
  xhrJson: ['playerAds'],
  xhrText: [],
  reels: ['v1', 'v2'],
};

/** www: ответы плеера правятся только на уровне сети, JSON.parse их не трогает. */
const PRUNED_WWW: PlayerDataResult = {
  ...PRUNED,
  jsonParse: ALL_ADS,
  fetchText: ['playerAds'],
  xhrText: ['playerAds'],
};

const UNTOUCHED: PlayerDataResult = {
  initial: ALL_ADS,
  initialVideo: 'test-video',
  jsonParse: ALL_ADS,
  fetchJson: ALL_ADS,
  fetchText: ALL_ADS,
  xhrJson: ALL_ADS,
  xhrText: ALL_ADS,
  reels: ['v1', 'ad', 'v2'],
};

/** Что записала страница /watch в window.__ytResult (в документе страницы или фрейма). */
async function resultOf<T>(target: Page | Frame): Promise<T> {
  await target.waitForFunction(() => '__ytResult' in window, undefined, { timeout: 10_000 });
  return target.evaluate(() => (window as unknown as { __ytResult: T }).__ytResult);
}

async function openWatch<T = PlayerDataResult>(
  extension: ExtensionHandle,
  server: TestServer,
  host = 'youtube.localhost',
  query = '',
): Promise<T> {
  const page = await extension.context.newPage();
  try {
    await page.goto(`${server.origin(host)}/watch?v=test-video${query}`);
    return await resultOf<T>(page);
  } finally {
    await page.close();
  }
}

test.describe('реклама в плеере YouTube', () => {
  test('рекламные поля удаляются на всех путях загрузки данных плеера', async ({
    extension,
    server,
  }) => {
    expect(await openWatch(extension, server)).toEqual(PRUNED);
    expect(await openWatch(extension, server, 'music.youtube.localhost')).toEqual(PRUNED);
    expect(await openWatch(extension, server, 'www.youtube.localhost')).toEqual(PRUNED_WWW);
  });

  test('на других сайтах скрипт не работает', async ({ extension, server }) => {
    expect(await openWatch(extension, server, 'site.localhost')).toEqual(UNTOUCHED);
  });

  test('во встроенном плеере на другом сайте реклама тоже удаляется', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('site.localhost')}/page.html`);
    const embedUrl = `${server.origin('youtube.localhost')}/watch?v=test-video`;
    const loaded = page.waitForEvent('framenavigated', (f) => f.url() === embedUrl);
    await page.evaluate((src) => {
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
    }, embedUrl);
    expect(await resultOf(await loaded)).toEqual(PRUNED);
  });

  test('выключение в настройках, белый список и глобальное выключение', async ({
    extension,
    server,
  }) => {
    // Переключатель на странице настроек.
    const options = await extension.extensionPage();
    const toggle = options.locator('#youtube-toggle');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(await openWatch(extension, server)).toEqual(UNTOUCHED);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(await openWatch(extension, server)).toEqual(PRUNED);

    // Поддомен в белом списке: там скрипт не работает, на остальном YouTube — работает.
    await extension.rpc({ type: 'allowSite', host: 'music.youtube.localhost' });
    expect(await openWatch(extension, server, 'music.youtube.localhost')).toEqual(UNTOUCHED);
    expect(await openWatch(extension, server)).toEqual(PRUNED);

    // Весь YouTube в белом списке.
    await extension.rpc({ type: 'allowSite', host: 'youtube.localhost' });
    expect(await openWatch(extension, server)).toEqual(UNTOUCHED);
    await extension.rpc({ type: 'removeAllowlistEntry', host: 'youtube.localhost' });
    await extension.rpc({ type: 'removeAllowlistEntry', host: 'music.youtube.localhost' });
    expect(await openWatch(extension, server)).toEqual(PRUNED);

    // Глобальное выключение защиты.
    await extension.rpc({ type: 'setEnabled', enabled: false });
    expect(await openWatch(extension, server)).toEqual(UNTOUCHED);
    await extension.rpc({ type: 'setEnabled', enabled: true });
    expect(await openWatch(extension, server)).toEqual(PRUNED);
  });

  test('регистрация скрипта переживает остановку service worker', async ({ extension, server }) => {
    await extension.stopServiceWorker();
    expect(await openWatch(extension, server)).toEqual(PRUNED);
  });
});

interface GuardsResult {
  bypassScriptRan: boolean;
  penalty: 'fired' | 'timeout';
  penaltyFast: boolean;
  frameShared: boolean;
  abnormalityCalled: boolean;
  toStrings: string[];
}

interface PlayerResult {
  calls: unknown[][];
  body: {
    params?: string;
    context: { client: { clientScreen?: string } };
    playbackContext: { contentPlaybackContext: { referer: string; lactMilliseconds: string } };
  };
}

const NATIVE_TO_STRINGS = [
  'function parse() { [native code] }',
  'function fetch() { [native code] }',
  'function then() { [native code] }',
];

test.describe('блокировка плеера YouTube за блокировщик (www)', () => {
  test('перехваты не обходятся, штрафная задержка ускорена, «аномалии» не срабатывают', async ({
    extension,
    server,
  }) => {
    expect(
      await openWatch<GuardsResult>(extension, server, 'www.youtube.localhost', '&scenario=guards'),
    ).toEqual({
      bypassScriptRan: false,
      penalty: 'fired',
      penaltyFast: true,
      frameShared: true,
      abnormalityCalled: false,
      toStrings: NATIVE_TO_STRINGS,
    });
    // Вне www эти приёмы не применяются (как в правилах uBO).
    expect(
      await openWatch<GuardsResult>(extension, server, 'youtube.localhost', '&scenario=guards'),
    ).toEqual({
      bypassScriptRan: true,
      penalty: 'timeout',
      penaltyFast: false,
      frameShared: false,
      abnormalityCalled: true,
      toStrings: NATIVE_TO_STRINGS,
    });
  });

  test('экран «блокировщики запрещены»: ролик перезапрашивается с другой стратегией', async ({
    extension,
    server,
  }) => {
    const result = await openWatch<PlayerResult>(
      extension,
      server,
      'www.youtube.localhost',
      '&scenario=wall',
    );
    expect(result.calls).toEqual([
      [
        'load',
        'wall-video',
        12,
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; channel) AppleWebKit/537.36',
      ],
    ]);
    // Запрос плеера изменён по первой стратегии, channel: как со страницы канала.
    expect(result.body.context.client.clientScreen).toBe('CHANNEL');
    expect(result.body.playbackContext.contentPlaybackContext.referer).toMatch(/#reloadxhr$/);
    expect(result.body.playbackContext.contentPlaybackContext.lactMilliseconds).toMatch(/^\d{13}$/);

    // Стойкая стена: каждая стратегия применяется по разу, затем исходный userAgent и стоп —
    // без бесконечного перезапроса.
    const steadyPage = await extension.context.newPage();
    let steady: PlayerResult;
    try {
      await steadyPage.goto(
        `${server.origin('www.youtube.localhost')}/watch?v=test-video&scenario=wall-steady`,
      );
      // Автомат идёт по стратегиям по одному тику MutationObserver на каждую.
      await steadyPage.waitForFunction(
        () =>
          (window as unknown as { __calls: unknown[][] }).__calls.filter((c) => c[0] === 'load')
            .length >= 4,
        undefined,
        { timeout: 10_000 },
      );
      // Ещё несколько контрольных тиков: зацикленный автомат добавил бы перезапросы.
      await steadyPage.waitForTimeout(2500);
      steady = await steadyPage.evaluate(
        () =>
          ({
            calls: (window as unknown as { __calls: unknown[][] }).__calls,
            body: (window as unknown as { __ytResult: PlayerResult }).__ytResult.body,
          }),
      );
    } finally {
      await steadyPage.close();
    }
    expect(steady.calls.map((call) => call[3])).toEqual([
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; channel) AppleWebKit/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; lactmilli) AppleWebKit/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; inline) AppleWebKit/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; yahi) AppleWebKit/537.36',
    ]);
    expect(steady.calls).toHaveLength(4);

    // Вне www перезапроса нет.
    const other = await openWatch<PlayerResult>(
      extension,
      server,
      'youtube.localhost',
      '&scenario=wall',
    );
    expect(other.calls).toEqual([]);
    expect(other.body.params).toBeUndefined();
  });

  test('вшитая в поток реклама (SSAP) перематывается', async ({ extension, server }) => {
    const result = await openWatch<PlayerResult>(
      extension,
      server,
      'www.youtube.localhost',
      '&scenario=ssap',
    );
    expect(result.calls).toEqual([['seek', 15]]);
  });
});
