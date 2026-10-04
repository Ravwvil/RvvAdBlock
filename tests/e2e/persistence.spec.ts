import { defaultSettings, enabledLists } from '../../src/shared/settings.ts';
import {
  DIST_E2E,
  displayOf,
  expect,
  launchExtension,
  openTestPage,
  removeProfileDir,
  tempProfileDir,
  test,
} from './helpers/extension.ts';

test.describe('сохранение состояния', () => {
  test('настройки и правила переживают остановку service worker', async ({ extension, server }) => {
    await extension.rpc({ type: 'allowSite', host: 'site.localhost' });
    await extension.rpc({ type: 'setRulesetEnabled', id: 'easyprivacy', enabled: false });

    await extension.stopServiceWorker();
    expect(await extension.serviceWorkerRunning()).toBe(false);

    // Навигация будит service worker: content script просит косметику.
    server.reset();
    const other = await openTestPage(extension.context, server, 'other.localhost');
    await expect.poll(() => displayOf(other, '#generic-ad')).toBe('none');
    expect(await extension.serviceWorkerRunning()).toBe(true);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false); // EasyList работает
    expect(server.requested('tracker.localhost', '/pixel/track.gif')).toBe(true); // выключен

    // Сайт из белого списка по-прежнему не фильтруется — ни сеть, ни косметика.
    server.reset();
    const site = await openTestPage(extension.context, server);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
    await site.waitForTimeout(700);
    expect(await displayOf(site, '#generic-ad')).toBe('block');

    const state = await extension.evaluate(
      async () => ({
        settings: (await chrome.storage.local.get('settings')).settings,
        rulesets: (await chrome.declarativeNetRequest.getEnabledRulesets()).sort(),
        dynamic: await chrome.declarativeNetRequest.getDynamicRules(),
      }),
      0,
    );
    expect(state.settings).toMatchObject({
      allowlist: ['site.localhost'],
      rulesets: { easylist: true, easyprivacy: false, ruadlist: true },
    });
    expect(state.rulesets).toEqual(
      enabledLists(defaultSettings())
        .filter((id) => id !== 'easyprivacy')
        .sort(),
    );
    expect(state.dynamic).toHaveLength(1);
  });

  test('настройки переживают перезапуск браузера', async ({ server }) => {
    const profile = tempProfileDir();
    const first = await launchExtension(DIST_E2E, profile);
    await first.rpc({ type: 'setEnabled', enabled: false });
    await first.rpc({ type: 'allowSite', host: 'shop.localhost' });
    await first.context.close();

    const second = await launchExtension(DIST_E2E, profile);
    try {
      await expect
        .poll(() => second.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets(), 0))
        .toEqual([]);
      expect(
        await second.evaluate(async () => (await chrome.storage.local.get('settings')).settings, 0),
      ).toMatchObject({ enabled: false, allowlist: ['shop.localhost'] });

      server.reset();
      const page = await openTestPage(second.context, server);
      expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
      await page.waitForTimeout(700);
      expect(await displayOf(page, '#generic-ad')).toBe('block');
    } finally {
      await second.context.close();
      removeProfileDir(profile);
    }
  });
});
