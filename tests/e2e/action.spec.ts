// Значок расширения показывает, работает ли защита на сайте вкладки. Сам значок из теста не
// прочитать, поэтому проверяется подсказка: она ставится тем же вызовом, что и значок
// (src/background/action.ts).
//
// Страницы, загруженной заранее (пререндер), здесь нет: под управлением Playwright Chromium
// пререндер не выполняет (статус PrerenderingDisabledByDevTools). Эта ветка покрыта unit-тестами.
import type { Page } from '@playwright/test';
import {
  DIST_E2E,
  expect,
  launchExtension,
  removeProfileDir,
  tempProfileDir,
  test as base,
  type ExtensionHandle,
  type LaunchOptions,
} from './helpers/extension.ts';
import type { TestServer } from './helpers/server.ts';

/** Расширение как сразу после установки (режим «только выбранные»), с включённым site.localhost. */
const test = base.extend<{ launch: LaunchOptions; selected: ExtensionHandle }>({
  launch: [{}, { option: true }],
  selected: async ({ server, launch }, use) => {
    server.reset();
    const profile = tempProfileDir();
    try {
      const extension = await launchExtension(DIST_E2E, profile, { ...launch, mode: 'selected' });
      await use(extension);
      await extension.context.close();
    } finally {
      removeProfileDir(profile);
    }
  },
});

interface Titles {
  readonly on: string;
  readonly idle: string;
  readonly off: string;
}

/** Тексты подсказок на языке браузера, в котором идёт тест. */
const titles = (extension: ExtensionHandle): Promise<Titles> =>
  extension.evaluate(
    () => ({
      on: chrome.i18n.getMessage('actionTitleOn'),
      idle: chrome.i18n.getMessage('actionTitleIdle'),
      off: chrome.i18n.getMessage('actionTitleOff'),
    }),
    0,
  );

/** Подсказка значка у вкладки со страницей page (id вкладки запоминается: адрес будет меняться). */
async function titleReader(extension: ExtensionHandle, page: Page): Promise<() => Promise<string>> {
  const tabId = await extension.tabIdOf(page);
  return () => extension.evaluate((id) => chrome.action.getTitle({ tabId: id }), tabId);
}

const quiet = (server: TestServer, host: string): string => `${server.origin(host)}/quiet.html`;

test.describe('значок вкладки', () => {
  test('режим «только выбранные»: красный — только у вкладки включённого сайта', async ({
    selected,
    server,
  }) => {
    const { on, idle } = await titles(selected);
    const page = await selected.context.newPage();
    await page.goto(quiet(server, 'site.localhost'));
    const title = await titleReader(selected, page);
    expect(await title()).toBe(idle);

    // Включение сайта меняет значок уже открытой вкладки, без перезагрузки страницы.
    await selected.rpc({ type: 'enableSite', host: 'site.localhost' });
    expect(await title()).toBe(on);

    // Переход на невключённый сайт: Chrome сам возвращает вкладке значок по умолчанию.
    await page.goto(quiet(server, 'other.localhost'));
    await expect.poll(title).toBe(idle);

    // Возврат на включённый сайт: значок ставит запрос content script.
    await page.goto(quiet(server, 'site.localhost'));
    await expect.poll(title).toBe(on);

    // Новая вкладка: у невключённого сайта — значок по умолчанию, у включённого — красный.
    const other = await selected.context.newPage();
    await other.goto(quiet(server, 'other.localhost'));
    expect(await (await titleReader(selected, other))()).toBe(idle);
    expect(await title()).toBe(on);
  });

  test('режим «везде»: у вкладки сайта из белого списка значок «защита выключена»', async ({
    extension,
    server,
  }) => {
    const { on, idle, off } = await titles(extension);
    await extension.rpc({ type: 'allowSite', host: 'allowed.localhost' });
    const page = await extension.context.newPage();
    await page.goto(quiet(server, 'allowed.localhost'));
    const title = await titleReader(extension, page);
    await expect.poll(title).toBe(idle);

    await page.goto(quiet(server, 'other.localhost'));
    await expect.poll(title).toBe(on);

    // Общий выключатель: значок «выключено» у всех вкладок; после включения — как было.
    await extension.rpc({ type: 'setEnabled', enabled: false });
    expect(await title()).toBe(off);
    await page.goto(quiet(server, 'allowed.localhost'));
    await expect(page.locator('#quiet')).toBeVisible();
    expect(await title()).toBe(off);
    await extension.rpc({ type: 'setEnabled', enabled: true });
    expect(await title()).toBe(idle);
  });
});

test.describe('значок вкладки: кэш переходов «назад/вперёд»', () => {
  test.use({ launch: { backForwardCache: true } });

  test('страница из кэша: значок ставится заново', async ({ selected, server }) => {
    const { on, idle } = await titles(selected);
    await selected.rpc({ type: 'enableSite', host: 'site.localhost' });
    const page = await selected.context.newPage();
    await page.goto(quiet(server, 'site.localhost'));
    const title = await titleReader(selected, page);
    await expect.poll(title).toBe(on);
    await page.goto(quiet(server, 'other.localhost'));
    await expect.poll(title).toBe(idle);

    // Показ из кэша не даёт события load, которого по умолчанию ждёт goBack.
    await page.goBack({ waitUntil: 'commit' });
    // Вторая запись pageshow — показ из кэша: документ не загружался заново.
    expect(await page.evaluate(() => (window as { __shown?: boolean[] }).__shown)).toEqual([
      false,
      true,
    ]);
    await expect.poll(title).toBe(on);
  });
});
