import { FILTER_LIST_IDS } from '../../src/shared/filter-lists.ts';
import { displayOf, expect, openTestPage, test } from './helpers/extension.ts';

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
    ).toEqual(FILTER_LIST_IDS.filter((id) => id !== 'easyprivacy' && id !== 'ruadlist').sort());

    const page = await openTestPage(extension.context, server);
    expect(server.requested('tracker.localhost', '/pixel/track.gif')).toBe(true); // EasyPrivacy
    expect(server.requested('xn--80aanufhx.localhost', '/idn.js')).toBe(true); // RU AdList
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false); // EasyList
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none'); // косметика EasyList
    expect(await displayOf(page, '#ru-ad')).toBe('block'); // косметика RU AdList выключена
  });
});
