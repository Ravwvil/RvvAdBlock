// Режим по умолчанию — «только на выбранных сайтах»: только что установленное расширение ничего
// не делает, пока сайт не включён в popup или в настройках.
import type { Page } from '@playwright/test';
import {
  DIST_E2E,
  displayOf,
  expect,
  launchExtension,
  openTestPage,
  removeProfileDir,
  tempProfileDir,
  test as base,
  type ExtensionHandle,
} from './helpers/extension.ts';

/** Расширение как сразу после установки: без перевода в режим «везде». */
const test = base.extend<{ fresh: ExtensionHandle }>({
  fresh: async ({ server }, use) => {
    server.reset();
    const profile = tempProfileDir();
    try {
      const extension = await launchExtension(DIST_E2E, profile, { mode: 'selected' });
      await use(extension);
      await extension.context.close();
    } finally {
      removeProfileDir(profile);
    }
  },
});

const registeredIds = (extension: ExtensionHandle): Promise<string[]> =>
  extension.evaluate(
    async () => (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id),
    0,
  );

async function openPopup(extension: ExtensionHandle, site: Page): Promise<Page> {
  const tabId = await extension.tabIdOf(site);
  const popup = await extension.context.newPage();
  await popup.goto(`chrome-extension://${extension.extensionId}/popup/popup.html?tabId=${tabId}`);
  return popup;
}

test.describe('режим «только на выбранных сайтах»', () => {
  test('после установки расширение ничего не блокирует, не скрывает и не регистрирует', async ({
    fresh,
    server,
  }) => {
    const site = await openTestPage(fresh.context, server);
    await site.waitForTimeout(700);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
    expect(server.requested('ads.localhost', '/frame-ad.js')).toBe(true);
    expect(server.requested('tracker.localhost', '/pixel/track.gif')).toBe(true);
    expect(await displayOf(site, '#generic-ad')).toBe('block');
    expect(await displayOf(site.frame({ url: /frame\.html$/ }), '#frame-ad')).toBe('block');

    // Скриптлеты не зарегистрированы и не выполняются.
    expect(await registeredIds(fresh)).toEqual([]);
    const scriptlets = await fresh.context.newPage();
    await scriptlets.goto(`${server.origin('scriptlets.localhost')}/scriptlets.html`);
    const result = await scriptlets.waitForFunction(
      () => (window as { __result?: { adsEnabled?: boolean } }).__result,
    );
    expect(((await result.jsonValue()) as { adsEnabled?: boolean }).adsEnabled).toBeUndefined();

    const popup = await openPopup(fresh, site);
    await expect(popup.locator('#site-toggle')).toHaveAttribute('aria-checked', 'false');
    await expect(popup.locator('#site-status')).toHaveAttribute('data-state', 'off');
  });

  test('включение сайта в popup: блокировка и скрытие — только на нём', async ({
    fresh,
    server,
  }) => {
    const site = await openTestPage(fresh.context, server);
    const popup = await openPopup(fresh, site);
    await popup.locator('#site-toggle').click();
    await expect(popup.locator('#site-toggle')).toHaveAttribute('aria-checked', 'true');
    await expect(popup.locator('#site-status')).toHaveAttribute('data-state', 'on');
    expect(await fresh.evaluate(() => chrome.declarativeNetRequest.getDynamicRules(), 0)).toEqual([
      expect.objectContaining({
        priority: 100,
        action: { type: 'allowAllRequests' },
        condition: expect.objectContaining({ excludedRequestDomains: ['site.localhost'] }),
      }),
    ]);

    server.reset();
    const reloaded = site.waitForEvent('load');
    await popup.locator('#reload').click();
    await reloaded;
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
    // Фрейм другого сайта во включённой вкладке тоже обрабатывается.
    expect(server.requested('ads.localhost', '/frame-ad.js')).toBe(false);
    await expect.poll(() => displayOf(site, '#generic-ad')).toBe('none');
    await expect
      .poll(() => displayOf(site.frame({ url: /frame\.html$/ }), '#frame-ad'))
      .toBe('none');

    // Другой сайт по-прежнему не тронут.
    server.reset();
    const other = await openTestPage(fresh.context, server, 'other.localhost');
    await other.waitForTimeout(700);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
    expect(await displayOf(other, '#generic-ad')).toBe('block');

    // Выключение в popup возвращает сайт в исходное состояние (прежний popup закрылся сам).
    const again = await openPopup(fresh, site);
    await expect(again.locator('#site-toggle')).toHaveAttribute('aria-checked', 'true');
    await again.locator('#site-toggle').click();
    await expect(again.locator('#site-toggle')).toHaveAttribute('aria-checked', 'false');
    server.reset();
    await site.reload();
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
  });

  test('скриптлеты: на включённом сайте — до скриптов страницы; во фрейме чужого плеера — внедрением', async ({
    fresh,
    server,
  }) => {
    await fresh.rpc({ type: 'enableSite', host: 'scriptlets.localhost' });
    await fresh.rpc({ type: 'enableSite', host: 'embed.localhost' });
    // Зарегистрированы только бандлы для включённых сайтов.
    const scripts = await fresh.evaluate(() => chrome.scripting.getRegisteredContentScripts(), 0);
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) {
      for (const pattern of script.matches ?? []) {
        expect(pattern, script.id).toMatch(/\.(scriptlets|embed)\.localhost\//);
      }
    }

    const direct = await fresh.context.newPage();
    await direct.goto(`${server.origin('scriptlets.localhost')}/scriptlets.html`);
    const result = await direct.waitForFunction(
      () => (window as { __result?: { adsEnabled?: boolean } }).__result,
    );
    expect(((await result.jsonValue()) as { adsEnabled?: boolean }).adsEnabled).toBe(false);

    // Сайт с чужим плеером: включён только он сам, хост плеера — нет.
    await fresh.rpc({ type: 'disableSite', host: 'scriptlets.localhost' });
    const embed = await fresh.context.newPage();
    await embed.goto(`${server.origin('embed.localhost')}/embed.html`);
    const player = embed.frame({ url: /scriptlets\.html$/ });
    if (!player) throw new Error('Фрейм плеера не найден');
    // Бандлы хоста плеера внедряет service worker — чуть позже document_start.
    await expect
      .poll(() => player.evaluate(() => (window as { adsEnabled?: boolean }).adsEnabled))
      .toBe(false);

    // Тот же плеер на невключённом сайте не трогается.
    const plain = await fresh.context.newPage();
    await plain.goto(`${server.origin('plain.localhost')}/embed.html`);
    const untouched = plain.frame({ url: /scriptlets\.html$/ });
    if (!untouched) throw new Error('Фрейм плеера не найден');
    await plain.waitForTimeout(700);
    expect(
      await untouched.evaluate(() => (window as { adsEnabled?: boolean }).adsEnabled),
    ).toBeUndefined();
  });

  test('popup: подсказка о встроенном плеере YouTube и сочетание клавиш', async ({
    fresh,
    server,
  }) => {
    /** Добавляет на страницу фрейм с «плеером YouTube» и ждёт его загрузки. */
    const embedPlayer = (page: Page): Promise<void> =>
      page.evaluate(
        (src) =>
          new Promise<void>((resolve) => {
            const frame = document.createElement('iframe');
            frame.src = src;
            frame.addEventListener('load', () => resolve());
            document.body.append(frame);
          }),
        `${server.origin('www.youtube.localhost')}/watch?v=test-video`,
      );

    await fresh.rpc({ type: 'enableSite', host: 'site.localhost' });
    const site = await fresh.context.newPage();
    await site.goto(`${server.origin('site.localhost')}/quiet.html`);

    // Без плеера подсказки нет. Счётчик появляется после остальных запросов popup.
    const before = await openPopup(fresh, site);
    await expect(before.locator('#blocked-count')).not.toHaveText('…');
    await expect(before.locator('#youtube-hint')).toBeHidden();
    // Сочетание клавиш — во всплывающей подсказке переключателя сайта.
    await expect(before.locator('#site-toggle')).toHaveAttribute('title', /Alt\+Shift\+S/);
    await before.close();

    // Плеер YouTube на включённом сайте, а сам YouTube не включён — скрипт для него не работает.
    await embedPlayer(site);
    const popup = await openPopup(fresh, site);
    await expect(popup.locator('#youtube-hint')).toBeVisible();
    await expect(popup.locator('#youtube-hint-text')).toContainText('youtube.localhost');
    expect(await registeredIds(fresh)).not.toContain('youtube-player-ads');

    await popup.locator('#youtube-hint-enable').click();
    await expect(popup.locator('#youtube-hint')).toBeHidden();
    await expect(popup.locator('#reload-banner')).toBeVisible();
    expect(await registeredIds(fresh)).toContain('youtube-player-ads');
    const settings = await fresh.rpc({ type: 'getSettings' });
    expect(settings.ok && settings.settings.sites).toEqual(['site.localhost', 'youtube.localhost']);

    // На сайте без защиты подсказки нет, хотя плеер на странице есть: там расширение не работает
    // вовсе, и это видно по статусу.
    await fresh.rpc({ type: 'disableSite', host: 'youtube.localhost' });
    const other = await fresh.context.newPage();
    await other.goto(`${server.origin('other.localhost')}/quiet.html`);
    await embedPlayer(other);
    const otherPopup = await openPopup(fresh, other);
    await expect(otherPopup.locator('#blocked-count')).not.toHaveText('…');
    await expect(otherPopup.locator('#site-status')).toHaveAttribute('data-state', 'off');
    await expect(otherPopup.locator('#youtube-hint')).toBeHidden();
  });

  test('страница настроек: выбор режима и список сайтов', async ({ fresh, server }) => {
    const options = await fresh.context.newPage();
    await options.goto(`chrome-extension://${fresh.extensionId}/options/options.html`);
    await expect(options.locator('#mode-selected')).toBeChecked();
    await expect(options.locator('#allowlist-empty')).toBeVisible();

    await options.locator('#allowlist-input').fill('https://site.localhost/any/page');
    await options.locator('#allowlist-input').press('Enter');
    await expect(options.locator('#allowlist-items li')).toContainText('site.localhost');
    // Запись появляется в списке, как только настройки сохранены; правило DNR — чуть позже.
    await expect
      .poll(async () => {
        const rules = await fresh.evaluate(() => chrome.declarativeNetRequest.getDynamicRules(), 0);
        return rules[0]?.condition.excludedRequestDomains;
      })
      .toEqual(['site.localhost']);
    const site = await openTestPage(fresh.context, server);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
    await expect.poll(() => displayOf(site, '#generic-ad')).toBe('none');

    // Режим «везде»: список под переключателем — белый список, он пуст; защита — на всех сайтах.
    await options.locator('#mode-all').check();
    await expect(options.locator('#allowlist-items li')).toHaveCount(0);
    await expect
      .poll(() => fresh.evaluate(() => chrome.declarativeNetRequest.getDynamicRules(), 0))
      .toEqual([]);
    server.reset();
    const other = await openTestPage(fresh.context, server, 'other.localhost');
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
    await expect.poll(() => displayOf(other, '#generic-ad')).toBe('none');

    // Обратно: список сайтов сохранился.
    await options.locator('#mode-selected').check();
    await expect(options.locator('#allowlist-items li')).toContainText('site.localhost');
  });
});
