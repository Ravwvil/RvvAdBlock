import { NO_ROOM_KEY } from '../../src/shared/rulesets-status.ts';
import { defaultSettings, enabledLists } from '../../src/shared/settings.ts';
import { displayOf, expect, openTestPage, test } from './helpers/extension.ts';

/** Списки, включённые по умолчанию: все, кроме AdGuard URL Tracking и Mobile Ads. */
const DEFAULT_IDS = enabledLists(defaultSettings());

test.describe('переключатели', () => {
  test('глобальное выключение через popup', async ({ extension, server }) => {
    const site = await openTestPage(extension.context, server);
    await expect.poll(() => displayOf(site, '#generic-ad')).toBe('none');
    const tabId = await extension.tabIdOf(site);

    const popup = await extension.context.newPage();
    await popup.goto(`chrome-extension://${extension.extensionId}/popup/popup.html?tabId=${tabId}`);
    const toggle = popup.locator('#global-toggle');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(popup.locator('#site-status')).toHaveAttribute('data-state', 'off');
    await expect(popup.locator('#reload-banner')).toBeVisible();

    expect(
      await extension.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets(), 0),
    ).toEqual([]);

    server.reset();
    const reloaded = site.waitForEvent('load');
    await popup.locator('#reload').click();
    await reloaded;
    // Ничего не блокируется и не скрывается.
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
    expect(server.requested('tracker.localhost', '/pixel/track.gif')).toBe(true);
    await site.waitForTimeout(700);
    expect(await displayOf(site, '#generic-ad')).toBe('block');

    // Повторное включение возвращает блокировку.
    await extension.rpc({ type: 'setEnabled', enabled: true });
    server.reset();
    await site.reload();
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
    await expect.poll(() => displayOf(site, '#generic-ad')).toBe('none');
  });

  test('выключение отдельного списка', async ({ extension, server }) => {
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easyprivacy', enabled: false });
    await extension.rpc({ type: 'setRulesetEnabled', id: 'ruadlist', enabled: false });
    expect(
      (await extension.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets(), 0)).sort(),
    ).toEqual(DEFAULT_IDS.filter((id) => id !== 'easyprivacy' && id !== 'ruadlist').sort());

    const page = await openTestPage(extension.context, server);
    expect(server.requested('tracker.localhost', '/pixel/track.gif')).toBe(true); // EasyPrivacy
    expect(server.requested('xn--80aanufhx.localhost', '/idn.js')).toBe(true); // RU AdList
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false); // EasyList
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none'); // косметика EasyList
    expect(await displayOf(page, '#ru-ad')).toBe('block'); // косметика RU AdList выключена
  });
});

test.describe('списки фильтров: общий лимит правил Chrome', () => {
  test('список, выключенный по умолчанию, включается в настройках', async ({
    extension,
    server,
  }) => {
    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options/options.html`);
    await expect(options.locator('#list-adguardmobile')).not.toBeChecked();
    await expect(options.locator('#list-adguardurltracking')).not.toBeChecked();
    await expect(options.locator('#list-adguardbase')).toBeChecked();

    // Пока список выключен, его правило не действует.
    const page = await openTestPage(extension.context, server);
    expect(server.requested('lists.localhost', '/adguardmobile.js')).toBe(true);

    await options.locator('#list-adguardmobile').check();
    await expect
      .poll(() => extension.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets(), 0))
      .toContain('adguardmobile');
    server.reset();
    await page.reload();
    expect(server.requested('lists.localhost', '/adguardmobile.js')).toBe(false);
    // Соседний выключенный список не затронут.
    expect(server.requested('lists.localhost', '/adguardurltracking.js')).toBe(true);
  });

  test('списки по умолчанию включены; список без места помечается в настройках', async ({
    extension,
  }) => {
    // В чистом профиле места хватает всем: списки сверх манифеста включает service worker.
    await expect
      .poll(
        async () =>
          (await extension.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets(), 0))
            .length,
      )
      .toBe(DEFAULT_IDS.length);

    const options = await extension.context.newPage();
    await options.goto(`chrome-extension://${extension.extensionId}/options/options.html`);
    await expect(options.locator('#list-adguardbase')).toBeChecked();
    await expect(options.locator('#list-adguardbase-noroom')).toBeHidden();

    // Нехватку места в общем лимите не воспроизвести в чистом профиле — статус пишем сами,
    // как это сделал бы service worker; страница настроек реагирует на изменение хранилища.
    await extension.evaluate(
      (key) => chrome.storage.local.set({ [key]: ['adguardbase'] }),
      NO_ROOM_KEY,
    );
    await expect(options.locator('#list-adguardbase-noroom')).toBeVisible();
    await expect(options.locator('#list-easylist-noroom')).toBeHidden();
    await extension.evaluate((key) => chrome.storage.local.set({ [key]: [] }), NO_ROOM_KEY);
    await expect(options.locator('#list-adguardbase-noroom')).toBeHidden();
  });
});
