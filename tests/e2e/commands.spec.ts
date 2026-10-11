// Сочетание клавиш «защита на этом сайте». Нажатие уровня браузера из Playwright не отправить:
// клавиши доставляются странице, а не браузеру. Поэтому событие передаётся напрямую обработчику,
// который service worker зарегистрировал в chrome.commands.onCommand; то, что сочетание объявлено
// в манифесте, проверяется через chrome.commands.getAll().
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

/** Расширение как сразу после установки: режим «только на выбранных сайтах». */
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

/** «Нажимает» сочетание во вкладке со страницей page (или во вкладке с заданным id). */
async function pressToggle(extension: ExtensionHandle, target: Page | number): Promise<void> {
  const tabId = typeof target === 'number' ? target : await extension.tabIdOf(target);
  // Запрос будит service worker, если Chrome успел его остановить.
  await extension.rpc({ type: 'getSettings' });
  const worker = extension.context
    .serviceWorkers()
    .find((w) => w.url().startsWith(`chrome-extension://${extension.extensionId}/`));
  if (!worker) throw new Error('Service worker расширения не запущен');
  await worker.evaluate(async (id) => {
    const tab = await chrome.tabs.get(id);
    // dispatch — служебный метод событий Chrome: вызывает зарегистрированные обработчики.
    const event = chrome.commands.onCommand as unknown as {
      dispatch(command: string, tab: chrome.tabs.Tab): void;
    };
    event.dispatch('toggle-site', tab);
  }, tabId);
}

const sitesOf = async (extension: ExtensionHandle): Promise<unknown> => {
  const response = await extension.rpc({ type: 'getSettings' });
  return response.ok ? [response.settings.sites, response.settings.allowlist] : response;
};

test.describe('сочетание клавиш', () => {
  // Сочетание по умолчанию Chrome назначает не любое: занятые самим браузером (например,
  // Alt+Shift+P, R, Z, X, A, B, T) он молча пропускает, и команда остаётся без клавиш.
  test('объявлено в манифесте: название и клавиши по умолчанию', async ({ extension }) => {
    const [commands, description] = await extension.evaluate(
      async () =>
        [await chrome.commands.getAll(), chrome.i18n.getMessage('commandToggleSite')] as const,
      0,
    );
    expect(description).not.toBe('');
    expect(commands.find((command) => command.name === 'toggle-site')).toEqual({
      name: 'toggle-site',
      shortcut: 'Alt+Shift+S',
      description,
    });
  });

  test('режим «только на выбранных»: включает сайт и перезагружает вкладку, затем выключает', async ({
    fresh,
    server,
  }) => {
    const site = await openTestPage(fresh.context, server);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);

    server.reset();
    let reloaded = site.waitForEvent('load');
    await pressToggle(fresh, site);
    await reloaded;
    expect(await sitesOf(fresh)).toEqual([['site.localhost'], []]);
    expect(server.requested('site.localhost', '/page.html')).toBe(true);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
    await expect.poll(() => displayOf(site, '#generic-ad')).toBe('none');

    server.reset();
    reloaded = site.waitForEvent('load');
    await pressToggle(fresh, site);
    await reloaded;
    expect(await sitesOf(fresh)).toEqual([[], []]);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
  });

  test('режим «везде»: добавляет сайт в белый список и убирает из него', async ({
    extension,
    server,
  }) => {
    const site = await openTestPage(extension.context, server);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);

    server.reset();
    let reloaded = site.waitForEvent('load');
    await pressToggle(extension, site);
    await reloaded;
    expect(await sitesOf(extension)).toEqual([[], ['site.localhost']]);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);

    server.reset();
    reloaded = site.waitForEvent('load');
    await pressToggle(extension, site);
    await reloaded;
    expect(await sitesOf(extension)).toEqual([[], []]);
    expect(server.requested('ads.localhost', '/ad.js')).toBe(false);
  });

  test('на странице расширения сочетание ничего не меняет', async ({ fresh }) => {
    const options = await fresh.extensionPage();
    const tabId = await fresh.evaluate(async () => (await chrome.tabs.getCurrent())?.id, 0);
    if (tabId === undefined) throw new Error('Не найдена вкладка страницы настроек');
    await pressToggle(fresh, tabId);
    await options.waitForTimeout(500);
    expect(await sitesOf(fresh)).toEqual([[], []]);
    // Обработчик действительно вызывался: то же «нажатие» на сайте меняет настройки (тест выше).
  });
});
