// Скрипт для рекламы в плеере YouTube — на локальной имитации страницы ролика.
// Сборка e2e добавляет youtube.localhost к доменам YouTube (см. scripts/build.ts).
import type { Frame, Page } from '@playwright/test';
import type { TestServer } from './helpers/server.ts';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';

interface YtResult {
  initial: string[];
  initialVideo: string;
  jsonParse: string[];
  fetchJson: string[];
  fetchText: string[];
  xhrJson: string[];
  reels: string[];
}

const ALL_ADS = ['adPlacements', 'adSlots', 'playerAds'];

const PRUNED: YtResult = {
  initial: [],
  initialVideo: 'test-video',
  jsonParse: [],
  fetchJson: [],
  fetchText: [],
  xhrJson: [],
  reels: ['v1', 'v2'],
};

const UNTOUCHED: YtResult = {
  initial: ALL_ADS,
  initialVideo: 'test-video',
  jsonParse: ALL_ADS,
  fetchJson: ALL_ADS,
  fetchText: ALL_ADS,
  xhrJson: ALL_ADS,
  reels: ['v1', 'ad', 'v2'],
};

/** Что увидела страница /watch (в документе страницы или фрейма). */
async function resultOf(target: Page | Frame): Promise<YtResult> {
  await target.waitForFunction(() => '__ytResult' in window);
  return target.evaluate(() => (window as unknown as { __ytResult: YtResult }).__ytResult);
}

async function watch(page: Page, server: TestServer, host: string): Promise<YtResult> {
  await page.goto(`${server.origin(host)}/watch`);
  return resultOf(page);
}

async function openWatch(
  extension: ExtensionHandle,
  server: TestServer,
  host = 'youtube.localhost',
): Promise<YtResult> {
  const page = await extension.context.newPage();
  try {
    return await watch(page, server, host);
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
    // На поддоменах (www, m, music) — тоже.
    expect(await openWatch(extension, server, 'www.youtube.localhost')).toEqual(PRUNED);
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
    const embedUrl = `${server.origin('youtube.localhost')}/watch`;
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
