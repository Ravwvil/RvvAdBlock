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
    await popup.goto(extension.popupUrl(tabId));
    const toggle = popup.locator('#global-toggle');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(popup.locator('#site-status')).toHaveAttribute('data-state', 'off');
    await expect(popup.locator('#reload-banner')).toBeVisible();

    expect(await extension.enabledRulesets()).toEqual([]);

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
    expect((await extension.enabledRulesets()).sort()).toEqual(
      DEFAULT_IDS.filter((id) => id !== 'easyprivacy' && id !== 'ruadlist').sort(),
    );

    const page = await openTestPage(extension.context, server);
    expect(server.requested('tracker.localhost', '/pixel/track.gif')).toBe(true); // EasyPrivacy
    expect(server.requested('xn--80aanufhx.localhost', '/idn.js')).toBe(true); // RU AdList
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false); // EasyList
    await expect.poll(() => displayOf(page, '#generic-ad')).toBe('none'); // косметика EasyList
    expect(await displayOf(page, '#ru-ad')).toBe('block'); // косметика RU AdList выключена
  });
});

test.describe('списки фильтров: сетевые правила', () => {
  test('список, выключенный по умолчанию, включается в настройках', async ({
    extension,
    server,
  }) => {
    const options = await extension.context.newPage();
    await options.goto(extension.optionsUrl());
    await expect(options.locator('#list-adguardmobile')).not.toBeChecked();
    await expect(options.locator('#list-adguardurltracking')).not.toBeChecked();
    await expect(options.locator('#list-adguardbase')).toBeChecked();

    // Пока список выключен, его правило не действует.
    const page = await openTestPage(extension.context, server);
    expect(server.requested('lists.localhost', '/adguardmobile.js')).toBe(true);

    await options.locator('#list-adguardmobile').check();
    await expect.poll(() => extension.enabledRulesets()).toContain('adguardmobile');
    server.reset();
    await page.reload();
    expect(server.requested('lists.localhost', '/adguardmobile.js')).toBe(false);
    // Соседний выключенный список не затронут.
    expect(server.requested('lists.localhost', '/adguardurltracking.js')).toBe(true);
  });

  test('отказ Chrome, переход из popup к спискам, выключение списка и восстановление', async ({
    extension,
    server,
  }) => {
    const site = await openTestPage(extension.context, server);
    const popup = await extension.context.newPage();
    await popup.goto(extension.popupUrl(await extension.tabIdOf(site)));
    await expect(popup.getByRole('main')).toHaveAttribute('aria-busy', 'false');
    await expect(popup.locator('#error')).toBeHidden();
    const warning = popup.locator('#network-warning');
    const text = popup.locator('#network-warning-text');
    await expect(warning).toBeHidden();
    expect((await extension.enabledRulesets()).sort()).toEqual([...DEFAULT_IDS].sort());

    // Убираем два набора из DNR, оставляя их выбранными. Только их повторное включение
    // отклоняем в worker. Остальные вызовы (включая отключение защиты) выполняет Chrome.
    const worker = extension.context.serviceWorkers()[0];
    if (!worker) throw new Error('Service worker расширения не запущен');
    const restore = await worker.evaluateHandle(async () => {
      const dnr = chrome.declarativeNetRequest;
      const update = dnr.updateEnabledRulesets.bind(dnr);
      await update({ disableRulesetIds: ['easylist', 'adguardbase'] });
      dnr.updateEnabledRulesets = (request) => {
        if (request.enableRulesetIds?.includes('easylist')) {
          return Promise.reject(new Error('The number of enabled static rules exceeds the limit.'));
        }
        if (request.enableRulesetIds?.includes('adguardbase')) {
          return Promise.reject(new Error('Internal error'));
        }
        return update(request);
      };
      return () => {
        dnr.updateEnabledRulesets = update;
      };
    });
    await extension.rpc({ type: 'setMode', mode: 'all' });
    await expect(warning).toBeVisible();
    await expect(text).toHaveText(/Chrome .*(2 списков|2 filter lists)\./);
    await expect(text).not.toContainText(/лимит|limit/i);

    const opened = extension.context.waitForEvent('page');
    await warning.getByRole('link').click();
    const options = await opened;
    await expect(options).toHaveURL(`${extension.optionsUrl()}#lists`);
    const base = options.locator('#list-adguardbase-warning');
    const easy = options.locator('#list-easylist-warning');
    await expect(options.locator('#list-adguardbase')).toBeChecked();
    for (const note of [base, easy]) {
      await expect(note).toBeVisible();
      await expect(note).toContainText(/Chrome .*(сетевые правила|network rules)/);
      await expect(note).not.toContainText(/лимит|limit/i);
    }
    await expect(options.locator('#list-ruadlist-warning')).toBeHidden();

    // При повторном открытии читается уже записанный статус. Выключение одного списка
    // оставляет предупреждение второго до успешной сверки.
    await popup.reload();
    await expect(warning).toBeVisible();
    await options.locator('#list-easylist').uncheck();
    await expect(options.locator('#lists-status')).not.toBeEmpty();
    await expect(easy).toBeHidden();
    await expect(base).toBeVisible();
    await expect(text).toHaveText(/Chrome .*(1 списка|1 filter list)\./);

    await popup.locator('#site-toggle').click();
    await expect(popup.locator('#site-status')).toHaveAttribute('data-state', 'off');
    await expect(warning).toBeHidden();
    await expect(base).toBeVisible();
    await popup.locator('#site-toggle').click();
    await expect(warning).toBeVisible();

    await popup.locator('#global-toggle').click();
    await expect(popup.locator('#global-toggle')).toHaveAttribute('aria-checked', 'false');
    await expect(warning).toBeHidden();
    await expect(base).toBeHidden();
    await popup.locator('#global-toggle').click();
    await expect(warning).toBeVisible();
    await expect(base).toBeVisible();

    await restore.evaluate((reset) => reset());
    await extension.rpc({ type: 'setMode', mode: 'all' });
    expect(await extension.enabledRulesets()).toContain('adguardbase');
    await expect(warning).toBeHidden();
    await expect(base).toBeHidden();
    await expect(popup.locator('#error')).toBeHidden();
  });

  test('нет предупреждения на невыбранном сайте и на странице расширения', async ({
    fresh,
    server,
  }) => {
    const site = await openTestPage(fresh.context, server);
    const options = await fresh.extensionPage();
    await fresh.evaluate(
      (key) => chrome.storage.local.set({ [key]: ['adguardbase'] }),
      NO_ROOM_KEY,
    );
    await expect(options.locator('#list-adguardbase-warning')).toBeVisible();
    const popup = await fresh.context.newPage();
    // У страницы расширения поле url в tabs.query может отсутствовать.
    const optionsId = await options.evaluate(async () => (await chrome.tabs.getCurrent())?.id);
    if (optionsId === undefined) throw new Error('Вкладка настроек не найдена');
    for (const id of [await fresh.tabIdOf(site), optionsId]) {
      await popup.goto(fresh.popupUrl(id));
      await expect(popup.getByRole('main')).toHaveAttribute('aria-busy', 'false');
      await expect(popup.locator('#error')).toBeHidden();
      await expect(popup.locator('#network-warning')).toBeHidden();
    }
  });
});
