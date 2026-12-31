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
    const launch = () => launchExtension(DIST_E2E, profile, { mode: 'preserve' });
    try {
      const first = await launch();
      try {
        await first.rpc({ type: 'enableSite', host: 'site.localhost' });
        await first.rpc({ type: 'allowSite', host: 'shop.localhost' });
        await first.rpc({ type: 'setEnabled', enabled: false });
        // Имитируем рассинхронизацию. После старта правило должно вернуться само,
        // без изменения настроек тестовой фикстурой.
        await first.evaluate(
          () => chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [1] }),
          undefined,
        );
        expect(await first.dynamicRules()).toEqual([]);
      } finally {
        await first.context.close();
      }

      const second = await launch();
      try {
        await expect
          .poll(() => second.dynamicRules())
          .toMatchObject([{ id: 1, condition: { excludedRequestDomains: ['site.localhost'] } }]);
        expect(await second.enabledRulesets()).toEqual([]);
        expect(await second.rpc({ type: 'getSettings' })).toMatchObject({
          ok: true,
          settings: {
            enabled: false,
            mode: 'selected',
            sites: ['site.localhost'],
            allowlist: ['shop.localhost'],
          },
        });

        server.reset();
        const page = await openTestPage(second.context, server);
        expect(server.requested('ads.localhost', '/ad.js')).toBe(true);

        // После включения сохранённый сайт снова получает и сетевую защиту, и CSS.
        await second.rpc({ type: 'setEnabled', enabled: true });
        server.reset();
        await page.reload();
        expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
        await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none');
      } finally {
        await second.context.close();
      }
    } finally {
      removeProfileDir(profile);
    }
  });
});
