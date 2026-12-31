// Закрытие всплывающих окон: обработчик chrome.tabs.onCreated на моке chrome.*.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PopupsModule from '../../../src/background/popups.ts';
import { FILTER_LIST_IDS } from '../../../src/shared/filter-lists.ts';
import { popupListPath, type PopupList } from '../../../src/shared/popups.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../../src/shared/settings.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from '../helpers/chrome-mock.ts';

const OPENER = 1;
const POPUP = 2;
const AD = 'https://ad.example/click?id=1';

const LISTS: Partial<Record<string, Partial<PopupList>>> = {
  easylist: {
    hosts: ['ad.example'],
    rules: [{ p: 1, d: ['video.example'] }],
  },
  ublock: { exceptions: [{ h: 'ok.ad.example' }] },
};

function packageFiles(lists = LISTS): Map<string, unknown> {
  return new Map(
    FILTER_LIST_IDS.map((id) => [
      popupListPath(id),
      { hosts: [], rules: [], exceptions: [], ...lists[id] },
    ]),
  );
}

let mock: ChromeMock;
let popups: typeof PopupsModule;
/** Как в service worker, но без общей очереди: задача выполняется сразу. */
const handleTabCreated = (tab: chrome.tabs.Tab): Promise<void> =>
  popups.handleTabCreated(tab, (task) => task());

async function setup(patch: Partial<Settings> = {}, files = packageFiles()): Promise<void> {
  mock = await installChromeMock({
    storage: { [SETTINGS_KEY]: { ...defaultSettings(), mode: 'all', ...patch } },
  });
  servePackageFiles(files);
  popups = await import('../../../src/background/popups.ts');
  mock.state.tabs.set(OPENER, { url: 'https://site.com/page' });
  clicks = new Map();
  mock.chrome.scripting.executeScript.mockImplementation((injection) =>
    Promise.resolve((clicks.get(injection.target.tabId) ?? []) as never),
  );
  clicked('https://site.com');
}

/** Записи content script о нажатиях: id вкладки → ответы её фреймов на executeScript. */
let clicks: Map<number, unknown[]>;

/** Нажатие во фрейме вкладки (по умолчанию — во вкладке-источнике и только что). */
function clicked(origin: string, href = '', time = Date.now(), tabId = OPENER): void {
  clicks.set(tabId, [{ result: null }, { result: { time, href, origin } }]);
}

/** Вкладка, если она ещё открыта, через ms миллисекунд переходит на другой адрес. */
function navigates(ms: number, tab: Partial<chrome.tabs.Tab>): void {
  setTimeout(() => {
    if (mock.state.tabs.has(POPUP)) mock.state.tabs.set(POPUP, tab);
  }, ms);
}

/** Страница открывает вкладку; возвращает true, если расширение её закрыло. */
async function opened(
  tab: Partial<chrome.tabs.Tab>,
  openerTabId: number | null = OPENER,
  created: Partial<chrome.tabs.Tab> = {},
) {
  mock.state.tabs.set(POPUP, tab);
  // Окно, открытое страницей, в событии создания уже «загружено» (пустое), адреса у него нет.
  const done = handleTabCreated({
    id: POPUP,
    status: 'complete',
    ...(openerTabId === null ? {} : { openerTabId }),
    ...created,
  } as chrome.tabs.Tab);
  await vi.runAllTimersAsync();
  await done;
  return !mock.state.tabs.has(POPUP);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('handleTabCreated', () => {
  it.each([
    { enabled: false },
    { popups: false },
    { allowlist: ['site.com'] },
    { allowlist: ['ad.example'] },
    { rulesets: { ...defaultSettings().rulesets, easylist: false } },
  ])('повторно проверяет настройки перед закрытием отложенного окна %j', async (patch) => {
    await setup();
    setTimeout(() => {
      void mock.chrome.storage.local.set({
        [SETTINGS_KEY]: { ...defaultSettings(), mode: 'all', ...patch },
      });
    }, 500);
    navigates(1000, { pendingUrl: AD });
    expect(await opened({ url: 'about:blank' })).toBe(false);
    expect(mock.chrome.tabs.remove).not.toHaveBeenCalled();
    expect(mock.state.session.closedPopups).toBeUndefined();
  });

  it('смена посторонней настройки не отменяет фильтр всплывающего окна', async () => {
    await setup();
    setTimeout(() => {
      void mock.chrome.storage.local.set({
        [SETTINGS_KEY]: { ...defaultSettings(), mode: 'all', youtubeAds: false },
      });
    }, 500);
    navigates(1000, { pendingUrl: AD });
    expect(await opened({ url: 'about:blank' })).toBe(true);
  });

  it('вкладка-источник успела закрыться до чтения адреса', async () => {
    await setup();
    mock.state.tabs.delete(OPENER);
    expect(await opened({ pendingUrl: AD })).toBe(false);
  });

  it('закрывает вкладку, открытую страницей на адрес из фильтров $popup', async () => {
    await setup();
    expect(await opened({ pendingUrl: AD })).toBe(true);
    expect(mock.chrome.tabs.remove).toHaveBeenCalledWith(POPUP);
  });

  it('закрытое окно записывается в журнал сессии: вкладка-источник, её сайт и хост окна', async () => {
    await setup();
    await opened({ pendingUrl: AD });
    expect(mock.state.session).toEqual({
      closedPopups: [{ tabId: OPENER, source: 'site.com', host: 'ad.example' }],
    });
    // Второе окно дописывается к первому; на диск (storage.local) журнал не попадает.
    await opened({ pendingUrl: 'https://ad.example/other' });
    expect(mock.state.session.closedPopups).toHaveLength(2);
    expect(Object.keys(mock.state.storage)).toEqual([SETTINGS_KEY]);
  });

  it('в журнал не попадают незакрытые окна и окна инкогнито', async () => {
    await setup();
    expect(await opened({ pendingUrl: 'https://shop.example/' })).toBe(false);
    // Пока шла проверка первого окна, прежнее нажатие устарело.
    clicked('https://site.com');
    expect(await opened({ pendingUrl: AD }, OPENER, { incognito: true })).toBe(true);
    expect(mock.state.session).toEqual({});
  });

  it('запись о нажатии читает сразу, не дожидаясь загрузки страницы-источника', async () => {
    await setup();
    await opened({ pendingUrl: AD });
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: OPENER, allFrames: true },
        injectImmediately: true,
      }),
    );
  });

  it('пользователь нажал в новой вкладке — дальше это его переходы, вкладка остаётся', async () => {
    await setup();
    // Вкладка открылась по обычной ссылке; через 3 секунды пользователь нажал в ней ссылку на
    // партнёрский адрес из фильтров.
    setTimeout(() => clicked('https://shop.example', AD, Date.now(), POPUP), 2900);
    navigates(3000, { url: 'https://shop.example/', pendingUrl: AD });
    expect(await opened({ url: 'https://shop.example/' })).toBe(false);
    expect(mock.chrome.tabs.remove).not.toHaveBeenCalled();
    // После нажатия наблюдение прекращается: вкладку больше не опрашивают.
    const polls = mock.chrome.tabs.get.mock.calls.filter(([id]) => id === POPUP).length;
    expect(polls).toBeLessThan(25);
  });

  it('нажатие во вкладке до её создания (запись от прежней страницы) не считается', async () => {
    await setup();
    clicked('https://shop.example', '', Date.now() - 1, POPUP);
    expect(await opened({ pendingUrl: AD })).toBe(true);
  });

  it('сигнал о нажатии сохраняет вкладку, даже если исходный документ уже исчез', async () => {
    await setup();
    const sender = {
      id: chrome.runtime.id,
      tab: { id: POPUP } as chrome.tabs.Tab,
      documentId: 'old',
    };
    setTimeout(() => {
      expect(popups.popupWatch(sender)).toBeDefined();
      popups.keepPopup(sender);
    }, 1400);
    // У нового документа нет записи о нажатии. Остаётся только сигнал старого.
    navigates(1401, { url: AD });
    expect(await opened({ url: 'https://shop.example/' })).toBe(false);
    expect(mock.chrome.tabs.remove).not.toHaveBeenCalled();
    expect(mock.state.session.closedPopups).toBeUndefined();
    expect(popups.popupWatch(sender)).toBeUndefined();
  });

  it('игнорирует ранний сигнал, другую вкладку, сообщение без документа и чужое расширение', async () => {
    await setup();
    const sender = {
      id: chrome.runtime.id,
      tab: { id: POPUP } as chrome.tabs.Tab,
      documentId: 'old',
    };
    setTimeout(() => popups.keepPopup(sender), 150);
    setTimeout(() => {
      popups.keepPopup({ ...sender, id: 'other' });
      popups.keepPopup({ ...sender, tab: { id: OPENER } as chrome.tabs.Tab });
      popups.keepPopup({ id: sender.id, tab: sender.tab });
    }, 1350);
    navigates(1400, { url: AD });
    expect(await opened({ url: 'https://shop.example/' })).toBe(true);
    expect(popups.popupWatch(sender)).toBeUndefined();
  });

  it('щелчок сразу после открытия (второй из двойного нажатия) закрытию не мешает', async () => {
    await setup();
    // Окно открылось под указателем, и второй щелчок пришёлся уже в него.
    setTimeout(() => clicked('https://ad.example', '', Date.now(), POPUP), 150);
    navigates(400, { url: AD });
    expect(await opened({ url: 'about:blank' })).toBe(true);
  });

  it('вкладка не отвечает на чтение нажатия — закрывается, не дожидаясь ответа', async () => {
    await setup();
    const opener = clicks.get(OPENER) ?? [];
    mock.chrome.scripting.executeScript.mockImplementation((injection) =>
      injection.target.tabId === OPENER
        ? Promise.resolve(opener as never)
        : // Рекламная страница показала alert при загрузке: скрипт в неё не попадает.
          new Promise<never>(() => undefined),
    );
    expect(await opened({ pendingUrl: AD })).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('вкладку без источника (закладки, другая программа) не проверяет', async () => {
    await setup();
    expect(await opened({ pendingUrl: AD }, null)).toBe(false);
    expect(mock.chrome.tabs.get).not.toHaveBeenCalled();
  });

  it('вкладку, открытую самим браузером, не проверяет, хотя источник у неё есть', async () => {
    await setup();
    // Ctrl+T, адресная строка, средняя кнопка мыши на ссылке: вкладка уже загружается.
    mock.state.tabs.set(POPUP, { pendingUrl: AD });
    await handleTabCreated({
      id: POPUP,
      openerTabId: OPENER,
      status: 'loading',
      pendingUrl: AD,
    } as chrome.tabs.Tab);
    expect(mock.chrome.tabs.get).not.toHaveBeenCalled();
    expect(mock.state.tabs.has(POPUP)).toBe(true);
  });

  it('без недавнего нажатия в источнике вкладку открыла не страница — она остаётся', async () => {
    await setup();
    // Нажатий не было вовсе (или content script не работает на этой странице).
    clicks.clear();
    expect(await opened({ pendingUrl: AD })).toBe(false);
    // Нажатие было давно: без действия пользователя страница окно открыть не могла.
    clicked('https://site.com', '', Date.now() - 5001);
    expect(await opened({ pendingUrl: AD })).toBe(false);
    clicked('https://site.com', '', Date.now() - 4000);
    expect(await opened({ pendingUrl: AD })).toBe(true);
  });

  it('вкладку с обычным адресом не трогает и перестаёт следить через 10 секунд', async () => {
    await setup();
    expect(await opened({ url: 'https://shop.example/' })).toBe(false);
    const polls = mock.chrome.tabs.get.mock.calls.filter(([id]) => id === POPUP).length;
    expect(polls).toBeGreaterThan(10);
    expect(polls).toBeLessThan(50);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('видит исходный адрес до перенаправления (pendingUrl)', async () => {
    await setup();
    // Сведения об источнике готовы только через 100 мс, а исходный адрес рекламной сети виден
    // 30 мс: потом во вкладке уже адрес рекламодателя.
    const click = { time: Date.now(), href: '', origin: 'https://site.com' };
    mock.chrome.scripting.executeScript.mockImplementation((injection) =>
      injection.target.tabId === OPENER
        ? new Promise((resolve) => setTimeout(() => resolve([{ result: click }] as never), 100))
        : Promise.resolve([] as never),
    );
    navigates(30, { url: 'https://shop.example/' });
    expect(await opened({ pendingUrl: AD })).toBe(true);
  });

  it('about:blank с переходом на рекламу: адрес появляется позже', async () => {
    await setup();
    navigates(2000, { url: 'about:blank', pendingUrl: AD });
    expect(await opened({ url: 'about:blank' })).toBe(true);
  });

  it('переход на рекламу после срока уже не закрывает вкладку', async () => {
    await setup();
    navigates(11_000, { url: AD });
    expect(await opened({ url: 'https://shop.example/' })).toBe(false);
  });

  it('не падает, если вкладку закрыли во время проверки', async () => {
    await setup();
    setTimeout(() => mock.state.tabs.delete(POPUP), 100);
    expect(await opened({ url: 'https://shop.example/' })).toBe(true);
    expect(mock.chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it('не закрывает адреса не http(s)', async () => {
    await setup({}, packageFiles({ easylist: { rules: [{ d: ['site.com'] }] } }));
    expect(await opened({ url: 'about:blank', pendingUrl: 'chrome://newtab/' })).toBe(false);
    clicked('https://site.com');
    expect(await opened({ pendingUrl: 'https://any.example/' })).toBe(true);
  });

  it('исключение @@…$popup из другого списка отменяет закрытие', async () => {
    await setup();
    expect(await opened({ pendingUrl: 'https://ok.ad.example/login' })).toBe(false);
  });

  it('выключенный список не участвует', async () => {
    await setup({ rulesets: { ...defaultSettings().rulesets, easylist: false } });
    expect(await opened({ pendingUrl: AD })).toBe(false);
  });

  it('переключатель «всплывающие окна» и общий выключатель: вкладка не опрашивается', async () => {
    for (const patch of [{ popups: false }, { enabled: false }]) {
      await setup(patch);
      expect(await opened({ pendingUrl: AD })).toBe(false);
      const polls = mock.chrome.tabs.get.mock.calls.filter(([id]) => id === POPUP).length;
      expect(polls).toBeLessThan(5);
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it('режим «all»: сайт-источник или адрес из белого списка — вкладка остаётся', async () => {
    await setup({ allowlist: ['site.com'] });
    expect(await opened({ pendingUrl: AD })).toBe(false);
    await setup({ allowlist: ['ad.example'] });
    expect(await opened({ pendingUrl: AD })).toBe(false);
  });

  it('режим «selected»: действует только на включённых сайтах', async () => {
    await setup({ mode: 'selected', sites: [] });
    expect(await opened({ pendingUrl: AD })).toBe(false);
    await setup({ mode: 'selected', sites: ['site.com'], allowlist: ['ad.example'] });
    // Белый список в этом режиме не действует.
    expect(await opened({ pendingUrl: AD })).toBe(true);
  });

  it('источник — служебная страница: вкладка остаётся', async () => {
    await setup();
    mock.state.tabs.set(OPENER, { url: 'chrome://extensions/' });
    expect(await opened({ pendingUrl: AD })).toBe(false);
  });

  it('вкладку по ссылке, на которую нажал пользователь, не закрывает', async () => {
    await setup();
    clicked('https://site.com', AD);
    expect(await opened({ pendingUrl: AD })).toBe(false);
    // Схема не важна: браузер мог сам заменить http на https.
    clicked('https://site.com', AD.replace('https:', 'http:'));
    expect(await opened({ pendingUrl: AD })).toBe(false);
    // Нажали на другую ссылку, а открылась реклама.
    clicked('https://site.com', 'https://site.com/article');
    expect(await opened({ pendingUrl: AD })).toBe(true);
  });

  it('по ссылке открылась реклама после перенаправления — закрывает', async () => {
    await setup();
    clicked('https://site.com', 'https://site.com/out?to=ad');
    navigates(50, { url: AD });
    expect(await opened({ pendingUrl: 'https://site.com/out?to=ad' })).toBe(true);
  });

  it('$domain= сверяется с фреймом, в котором нажал пользователь', async () => {
    await setup();
    // Нажатие на самой странице (site.com): фильтр для video.example не подходит.
    expect(await opened({ pendingUrl: 'https://any.example/' })).toBe(false);
    clicked('https://video.example');
    expect(await opened({ pendingUrl: 'https://any.example/' })).toBe(true);
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: { tabId: OPENER, allFrames: true } }),
    );
  });

  it('из нескольких фреймов берётся самое позднее нажатие', async () => {
    await setup();
    clicks.set(OPENER, [
      { result: { time: Date.now() - 900, href: '', origin: 'https://video.example' } },
      { result: { time: Date.now() - 100, href: '', origin: 'https://site.com' } },
    ]);
    expect(await opened({ pendingUrl: 'https://any.example/' })).toBe(false);
  });

  it('фрейм без своего адреса (песочница): источником считается сама страница', async () => {
    await setup();
    clicked('null');
    expect(await opened({ pendingUrl: AD })).toBe(true);
    expect(await opened({ pendingUrl: 'https://any.example/' })).toBe(false);
  });

  it('источник недоступен для скриптов — вкладка остаётся, ошибки нет', async () => {
    await setup();
    mock.chrome.scripting.executeScript.mockImplementation(() =>
      Promise.reject(new Error('Cannot access contents of the page')),
    );
    expect(await opened({ pendingUrl: AD })).toBe(false);
  });

  it('таблица не загрузилась — ошибка, вкладка остаётся; следующая попытка читает файл заново', async () => {
    await setup({}, new Map());
    mock.state.tabs.set(POPUP, { pendingUrl: AD });
    const failed = handleTabCreated({
      id: POPUP,
      openerTabId: OPENER,
      status: 'complete',
    } as chrome.tabs.Tab);
    const outcome = expect(failed).rejects.toThrow(/popups\//);
    await vi.runAllTimersAsync();
    await outcome;
    expect(mock.state.tabs.has(POPUP)).toBe(true);

    servePackageFiles(packageFiles());
    expect(await opened({ pendingUrl: AD })).toBe(true);
  });
});
