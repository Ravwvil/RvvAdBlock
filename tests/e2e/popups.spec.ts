// Всплывающие окна: вкладка, открытая страницей, закрывается по фильтрам $popup встроенных списков
// (фикстуры ublock.txt и easylist.txt, страница /popups.html локального сервера).
import type { Page } from '@playwright/test';
import { KEEP_POPUP } from '../../src/shared/popup-click.ts';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';
import type { TestServer } from './helpers/server.ts';

interface CreatedTab {
  readonly id: number;
  readonly opener: number | null;
  readonly status: string | null;
}

interface TabLog {
  readonly created: CreatedTab[];
  readonly removed: number[];
}
type LogWindow = Window & { __tabLog?: TabLog };

/**
 * Нажимает на странице и возвращает данные события создания вкладки. За вкладками следит страница
 * расширения: Playwright может не успеть сообщить о вкладке, закрытой через несколько миллисекунд.
 * Страница выводится вперёд, как у пользователя: источником новой вкладки Chrome считает активную.
 */
async function observeOpening(
  extension: ExtensionHandle,
  page: Page,
  selector: string,
  button: 'left' | 'middle' = 'left',
): Promise<CreatedTab> {
  const click = async (): Promise<void> => {
    await page.bringToFront();
    if (!selector.startsWith('frame:')) {
      await page.click(selector, { button });
      return;
    }
    const target = page.frameLocator('#popframe').locator(selector.slice('frame:'.length));
    // Проверяем, что движение мыши дошло до кнопки во фрейме. Сам клик
    // выполняем один раз. Отдельно проверяем вызов window.open до события tabs.
    await expect
      .poll(async () => {
        await target.hover();
        return target.evaluate((node) => node.matches(':hover'));
      })
      .toBe(true);
    await target.click({ button });
    await expect(target).toHaveAttribute('data-opened', 'yes');
  };
  await extension.evaluate(() => {
    const w = window as LogWindow;
    if (w.__tabLog) {
      w.__tabLog.created.length = 0;
      return;
    }
    const log: TabLog = (w.__tabLog = { created: [], removed: [] });
    chrome.tabs.onCreated.addListener((tab) => {
      if (tab.id !== undefined)
        log.created.push({
          id: tab.id,
          opener: tab.openerTabId ?? null,
          status: tab.status ?? null,
        });
    });
    chrome.tabs.onRemoved.addListener((tabId) => log.removed.push(tabId));
  }, undefined);
  await click();
  const created = (): Promise<CreatedTab[]> =>
    extension.evaluate(() => (window as LogWindow).__tabLog?.created ?? [], undefined);
  await expect.poll(async () => (await created()).length).toBe(1);
  return (await created())[0]!;
}

async function openBy(
  extension: ExtensionHandle,
  page: Page,
  selector: string,
  button: 'left' | 'middle' = 'left',
): Promise<number> {
  return (await observeOpening(extension, page, selector, button)).id;
}

const isClosed = (extension: ExtensionHandle, tabId: number): Promise<boolean> =>
  extension.evaluate((id) => (window as LogWindow).__tabLog?.removed.includes(id) ?? false, tabId);

async function expectClosed(extension: ExtensionHandle, tabId: number): Promise<void> {
  await expect.poll(() => isClosed(extension, tabId)).toBe(true);
}

/** Вкладка загрузила страницу с адресом url и после этого осталась открытой. */
async function expectOpen(extension: ExtensionHandle, tabId: number, url: RegExp): Promise<void> {
  await expect
    .poll(() =>
      extension.evaluate(async (id) => {
        const tab = await chrome.tabs.get(id).catch(() => null);
        return tab?.status === 'complete' ? (tab.url ?? '') : '';
      }, tabId),
    )
    .toMatch(url);
  // Адрес уже проверен расширением: если бы он подошёл под фильтр, вкладка закрылась бы сразу.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(await isClosed(extension, tabId)).toBe(false);
}

async function openPopupsPage(
  extension: ExtensionHandle,
  server: TestServer,
  host = 'site.localhost',
): Promise<Page> {
  // Страница расширения открывается заранее: она следит за вкладками (см. openBy).
  await (await extension.extensionPage()).bringToFront();
  const page = await extension.context.newPage();
  await page.goto(`${server.origin(host)}/popups.html`);
  await page.frameLocator('#popframe').locator('#frame-open').waitFor();
  return page;
}

const LANDING = /^http:\/\/plain\.localhost:\d+\/landing\.html$/;
const AD = /^http:\/\/popad\.localhost:\d+\/landing\.html$/;

test.describe('всплывающие окна', () => {
  test('window.open на рекламный хост — вкладка закрывается, на обычный — остаётся', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const ad = await openBy(extension, page, '#open-ad');
    await expectClosed(extension, ad);
    const plain = await openBy(extension, page, '#open-plain');
    await expectOpen(extension, plain, LANDING);
  });

  test('закрытые окна видны в popup вкладки, которая их открыла', async ({ extension, server }) => {
    const page = await openPopupsPage(extension, server);
    for (let i = 0; i < 2; i++) {
      await expectClosed(extension, await openBy(extension, page, '#open-ad'));
    }
    const [cosmeticLabel, closedLabel] = await extension.evaluate(
      () =>
        [
          chrome.i18n.getMessage('popupSiteCosmetic'),
          chrome.i18n.getMessage('popupSiteClosed'),
        ] as const,
      0,
    );
    const popupOf = async (tab: Page): Promise<Page> => {
      const popup = await extension.context.newPage();
      await popup.goto(extension.popupUrl(await extension.tabIdOf(tab)));
      return popup;
    };
    const popup = await popupOf(page);
    await popup.locator('#site-details summary').click();
    await expect(popup.locator('#site-details-list li')).toHaveText([
      `${cosmeticLabel}1`,
      `${closedLabel}2`,
      'popad.localhost ×2',
    ]);

    // Другая вкладка того же сайта окон не открывала.
    const second = await extension.context.newPage();
    await second.goto(server.origin('site.localhost') + '/popups.html?second');
    const other = await popupOf(second);
    await other.locator('#site-details summary').click();
    await expect(other.locator('#site-details-list li')).toHaveText([`${cosmeticLabel}1`]);
  });

  for (const button of ['#open-window', '#open-noopener', '#open-blank']) {
    test(`рекламное окно ${button} — закрытие только при известном источнике`, async ({
      extension,
      server,
    }) => {
      const page = await openPopupsPage(extension, server);
      const source = await extension.tabIdOf(page);
      const tab = await observeOpening(extension, page, button);
      const event = `${button} status=${tab.status}, openerTabId=${tab.opener ?? 'нет'}`;
      console.log(event);
      // В некоторых сборках Chrome у отдельного окна нет openerTabId. Как и для
      // закладок, в этом случае источник нельзя угадывать по активной вкладке.
      if (button === '#open-window' && tab.opener === null) {
        await expectOpen(extension, tab.id, AD);
        return;
      }
      expect(tab.opener, event).toBe(source);
      await expectClosed(extension, tab.id);
    });
  }

  test('адрес рекламной сети, который сразу перенаправляет на другой сайт, — закрывается', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const tabId = await openBy(extension, page, '#open-redirect');
    await expectClosed(extension, tabId);
    expect(server.requested('popad.localhost', '/redirect')).toBe(true);
  });

  test('исключение @@…$popup из другого списка оставляет вкладку', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const tabId = await openBy(extension, page, '#open-excepted');
    await expectOpen(extension, tabId, /popad\.localhost:\d+\/allowed\.html$/);
  });

  test('$third-party: с другого сайта — закрывается, со своего — остаётся', async ({
    extension,
    server,
  }) => {
    const foreign = await openPopupsPage(extension, server);
    await expectClosed(extension, await openBy(extension, foreign, '#open-3p'));

    const own = await openPopupsPage(extension, server, 'www.pop3p.localhost');
    const tabId = await openBy(extension, own, '#open-3p');
    await expectOpen(extension, tabId, /pop3p\.localhost:\d+\/landing\.html$/);
  });

  test('$third-party на общем публичном суффиксе: соседний сайт — чужой, свой поддомен — нет', async ({
    extension,
    server,
  }) => {
    // platform.localhost в списке публичных суффиксов сборки — как github.io в настоящем.
    const neighbour = await openPopupsPage(extension, server, 'other.platform.localhost');
    await expectClosed(extension, await openBy(extension, neighbour, '#open-platform'));

    const own = await openPopupsPage(extension, server, 'www.shop.platform.localhost');
    const tabId = await openBy(extension, own, '#open-platform');
    await expectOpen(extension, tabId, /shop\.platform\.localhost:\d+\/landing\.html$/);
  });

  test('$domain=: фильтр действует только на окна, открытые с указанного сайта', async ({
    extension,
    server,
  }) => {
    const other = await openPopupsPage(extension, server);
    const kept = await openBy(extension, other, '#open-domain');
    await expectOpen(extension, kept, /plain\.localhost:\d+\/landing-ad\.html$/);

    const site = await openPopupsPage(extension, server, 'popsite.localhost');
    await expectClosed(extension, await openBy(extension, site, '#open-domain'));
  });

  test('ссылка на рекламный хост, на которую нажал пользователь, открывается', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const tabId = await openBy(extension, page, '#link-ad');
    await expectOpen(extension, tabId, AD);
  });

  test('вкладка, открытая самим браузером, не закрывается — даже сразу после нажатия на сайте', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    await expectClosed(extension, await openBy(extension, page, '#open-ad'));
    // Новая вкладка браузера, как по Ctrl+T (Playwright открывает её тем же путём): её источник —
    // активная вкладка сайта, нажатие в ней было только что, адрес — рекламный.
    await page.bringToFront();
    const typed = await extension.context.newPage();
    await typed.goto(`${server.origin('popad.localhost')}/landing.html`);
    await typed.waitForTimeout(1000);
    expect(typed.isClosed()).toBe(false);
    await typed.close();

    // Ссылка, открытая средней кнопкой мыши, — тоже вкладка браузера, а не окно страницы. Адрес
    // ссылки обычный, а перенаправляет она на рекламный хост: от закрытия такую вкладку спасает
    // только то, что открыл её браузер, — доверенной ссылкой её конечный адрес не является.
    const middle = await openBy(extension, page, '#link-redirect', 'middle');
    await expectOpen(extension, middle, AD);
  });

  test('нажатие на ещё загружающейся странице: окно закрывается, не дожидаясь её загрузки', async ({
    extension,
    server,
  }) => {
    await (await extension.extensionPage()).bringToFront();
    const page = await extension.context.newPage();
    // Скрипт в конце страницы отвечает через 4 секунды: всё это время документ «загружается».
    await page.goto(`${server.origin('site.localhost')}/popups.html?slow`, { waitUntil: 'commit' });
    await page.locator('#link-shadow').waitFor();
    const tabId = await openBy(extension, page, '#open-ad');
    await expect.poll(() => isClosed(extension, tabId), { timeout: 2500 }).toBe(true);
    expect(await page.evaluate(() => document.readyState)).toBe('loading');
  });

  test('ссылка, содержимое которой лежит в shadow root, тоже считается нажатой ссылкой', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const tabId = await openBy(extension, page, '#link-shadow');
    await expectOpen(extension, tabId, AD);
  });

  test('пользователь нажал ссылку в новой вкладке — она не закрывается под рукой', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const worker = extension.context.serviceWorkers()[0];
    if (!worker) throw new Error('Service worker расширения не запущен');
    // Удерживаем ответ о вставке стилей до смены документа. Проверка нажатия
    // не должна зависеть от скорости подготовки косметики.
    const gate = await worker.evaluateHandle(() => {
      const insert = chrome.scripting.insertCSS.bind(chrome.scripting);
      let release!: () => void;
      const resume = new Promise<void>((resolve) => {
        release = resolve;
      });
      const waiting = new Set<number>();
      chrome.scripting.insertCSS = async (request) => {
        await insert(request);
        waiting.add(request.target.tabId);
        await resume;
      };
      return {
        waiting: (id: number) => waiting.has(id),
        resume: () => {
          chrome.scripting.insertCSS = insert;
          release();
        },
      };
    });
    // Сайт открыл обычную вкладку; в первые секунды пользователь нажимает в ней партнёрскую
    // ссылку, которая идёт через хост из фильтров $popup.
    const [opened, tabId] = await Promise.all([
      extension.context.waitForEvent('page'),
      openBy(extension, page, '#open-plain'),
    ]);
    await expect.poll(() => gate.evaluate((g, id) => g.waiting(id), tabId)).toBe(true);
    const signals = await worker.evaluateHandle(
      ({ type, id }) => {
        let received = 0;
        chrome.runtime.onMessage.addListener((message: unknown, sender) => {
          if (message === type && sender.tab?.id === id) received++;
        });
        return () => received;
      },
      { type: KEEP_POPUP, id: tabId },
    );
    // Не мгновенно: щелчок в первую секунду считается вторым из двойного нажатия по сайту.
    await opened.locator('#go-partner').waitFor();
    await opened.waitForTimeout(1300);
    await opened.locator('#go-partner').click();
    await opened.waitForURL(/\/landing-ad\.html$/);
    await gate.evaluate((g) => g.resume());
    await expect.poll(() => signals.evaluate((read) => read())).toBe(1);
    await opened.waitForTimeout(1000);
    expect(opened.isClosed()).toBe(false);
    expect(server.requested('popad.localhost', '/redirect')).toBe(true);
  });

  test('окно из фрейма чужого сайта: $domain= сверяется с фреймом, где было нажатие', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const fromFrame = await openBy(extension, page, 'frame:#frame-open');
    await expectClosed(extension, fromFrame);
    // Тот же адрес, открытый самой страницей, под фильтр для фрейма не подходит.
    const fromPage = await openBy(extension, page, '#open-plain');
    await expectOpen(extension, fromPage, LANDING);
  });

  test('белый список, переключатель в настройках и выключенный список — вкладка остаётся', async ({
    extension,
    server,
  }) => {
    const page = await openPopupsPage(extension, server);
    const open = (): Promise<number> => openBy(extension, page, '#open-ad');

    await extension.rpc({ type: 'allowSite', host: 'site.localhost' });
    await expectOpen(extension, await open(), AD);
    await extension.rpc({ type: 'disallowSite', host: 'site.localhost' });
    await expectClosed(extension, await open());

    await extension.rpc({ type: 'setRulesetEnabled', id: 'ublock', enabled: false });
    await expectOpen(extension, await open(), AD);
    await extension.rpc({ type: 'setRulesetEnabled', id: 'ublock', enabled: true });
    await expectClosed(extension, await open());

    // Переключатель на странице настроек.
    const options = await extension.extensionPage();
    const toggle = options.locator('#popups-toggle');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expectOpen(extension, await open(), AD);
  });

  test('режим «только на выбранных сайтах»: окна закрываются лишь на включённых сайтах', async ({
    fresh,
    server,
  }) => {
    const page = await openPopupsPage(fresh, server);
    await expectOpen(fresh, await openBy(fresh, page, '#open-ad'), AD);

    await fresh.rpc({ type: 'enableSite', host: 'site.localhost' });
    await page.reload();
    await expectClosed(fresh, await openBy(fresh, page, '#open-ad'));
  });
});
