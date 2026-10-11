import type { Page } from '@playwright/test';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';
import type { TestServer } from './helpers/server.ts';

interface ScriptletResult {
  adsEnabled?: boolean;
  adguardFlag?: boolean;
  trustedOk?: string;
  trustedFlag?: string;
  genericFlag?: boolean;
  entityFlag?: boolean;
  patternFlag?: boolean;
  patternAdg?: boolean;
  entityTrap: string;
  aopr: string;
  jsonParse: string[];
  vast: string;
  m3u: string;
  feed: string[];
  bannerClass: string;
}

async function openScriptletsPage(
  extension: ExtensionHandle,
  server: TestServer,
  host: string,
): Promise<{ page: Page; result: ScriptletResult }> {
  const page = await extension.context.newPage();
  await page.goto(`${server.origin(host)}/scriptlets.html`);
  const handle = await page.waitForFunction(
    () => (window as { __result?: ScriptletResult }).__result,
  );
  return { page, result: (await handle.jsonValue()) as ScriptletResult };
}

test.describe('скриптлеты из списков (код uBO)', () => {
  test('выполняются до скриптов страницы, в обоих мирах, с аргументами из списков', async ({
    extension,
    server,
  }) => {
    const { result } = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    // MAIN, document_start: страница видит подготовленные значения в своём первом скрипте.
    expect(result.adsEnabled).toBe(false);
    expect(result.aopr).toBe('threw');
    expect(result.jsonParse).toEqual(['content']);
    // Синтаксис AdGuard, trusted-* из доверенного списка и общее правило.
    expect(result.adguardFlag).toBe(true);
    expect(result.trustedOk).toBe('ok');
    expect(result.genericFlag).toBe(true);
    // trusted-* из недоверенного списка (EasyList) в сборку не попал.
    expect(result.trustedFlag).toBeUndefined();
    // Реклама в плеере: VAST без <Ad>, HLS без рекламного сегмента, JSON ленты без ads.
    expect(result.vast).not.toContain('<Ad');
    expect(result.vast).toContain('VAST');
    expect(result.m3u).not.toContain('ad-segment');
    expect(result.m3u).toContain('content-2.ts');
    expect(result.feed).toEqual(['items']);
    // ISOLATED: remove-class.
    expect(result.bannerClass).toBe('banner');
  });

  test('правило хоста действует на поддоменах, исключения #@#+js снимают вызов или все', async ({
    extension,
    server,
  }) => {
    const sub = (await openScriptletsPage(extension, server, 'sub.scriptlets.localhost')).result;
    expect(sub.adsEnabled).toBeUndefined();
    expect(sub.aopr).toBe('threw');
    expect(sub.jsonParse).toEqual(['content']);

    const off = (await openScriptletsPage(extension, server, 'off.scriptlets.localhost')).result;
    expect(off.adsEnabled).toBeUndefined();
    expect(off.aopr).toBe('no-throw');
    expect(off.genericFlag).toBeUndefined();
    expect(off.bannerClass).toBe('banner ad-class entity-class');

    // Другой сайт: только общее правило.
    const other = (await openScriptletsPage(extension, server, 'site.localhost')).result;
    expect(other.genericFlag).toBe(true);
    expect(other.adsEnabled).toBeUndefined();
    // На YouTube, пока там работает встроенный скрипт, скриптлеты списков не выполняются.
    const own = (await openScriptletsPage(extension, server, 'youtube.localhost')).result;
    expect(own.genericFlag).toBeUndefined();
  });

  test('скриптлет AdGuard, которого нет в uBO, выполняется кодом AdGuard Scriptlets', async ({
    extension,
    server,
  }) => {
    /** Адрес, который получит картинка, созданная страницей с таким src. */
    const srcOf = (page: Page, src: string): Promise<string> =>
      page.evaluate((value) => {
        const img = document.createElement('img');
        img.src = value;
        document.body.append(img);
        return img.src;
      }, src);

    // prevent-element-src-loading: адрес из правила подменяется пустой картинкой, запрос не уходит.
    const { page } = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    expect(await srcOf(page, '/img/adg-blocked.png')).toMatch(/^data:image\/gif;base64,/);
    expect(await srcOf(page, '/img/adg-plain.png')).toMatch(/\/img\/adg-plain\.png$/);
    await expect
      .poll(() => server.requests.some((r) => r.path === '/img/adg-plain.png'))
      .toBe(true);
    expect(server.requests.some((r) => r.path === '/img/adg-blocked.png')).toBe(false);

    // На другом сайте правило не действует.
    const other = await openScriptletsPage(extension, server, 'site.localhost');
    expect(await srcOf(other.page, '/img/adg-blocked.png')).toMatch(/\/img\/adg-blocked\.png$/);
  });

  test('YouTube: правила uBO из списков вместо встроенного скрипта', async ({
    extension,
    server,
  }) => {
    type Flags = { ytListFlag?: boolean; ytAdgFlag?: boolean; genericFlag?: boolean };
    const flags = async () => {
      const { page } = await openScriptletsPage(extension, server, 'youtube.localhost');
      return page.evaluate(() => {
        const { ytListFlag, ytAdgFlag, genericFlag } = window as Flags;
        return { ytListFlag, ytAdgFlag, genericFlag };
      });
    };
    const builtIn = (): Promise<boolean> =>
      extension.evaluate(
        async () =>
          (await chrome.scripting.getRegisteredContentScripts({ ids: ['youtube-player-ads'] }))
            .length === 1,
        0,
      );

    // По умолчанию — встроенный скрипт: ни одно правило списков на YouTube не выполняется.
    expect(await builtIn()).toBe(true);
    expect(await flags()).toEqual({});

    // Правила из списков: работают правила uBO (и для YouTube, и общее), встроенный скрипт снят.
    // Правило AdGuard для YouTube не выполняется.
    await extension.rpc({ type: 'setYoutubeFromLists', enabled: true });
    expect(await builtIn()).toBe(false);
    expect(await flags()).toEqual({ ytListFlag: true, genericFlag: true });

    // Реклама в плеере не убирается вовсе — значит, и правилами.
    await extension.rpc({ type: 'setYoutubeAds', enabled: false });
    expect(await builtIn()).toBe(false);
    expect(await flags()).toEqual({});

    await extension.rpc({ type: 'setYoutubeAds', enabled: true });
    await extension.rpc({ type: 'setYoutubeFromLists', enabled: false });
    expect(await builtIn()).toBe(true);
    expect(await flags()).toEqual({});
  });

  test('белый список, переключатель в настройках и глобальное выключение', async ({
    extension,
    server,
  }) => {
    const check = async (expected: boolean | undefined): Promise<void> => {
      const { page, result } = await openScriptletsPage(extension, server, 'scriptlets.localhost');
      expect(result.adsEnabled).toBe(expected);
      await page.close();
    };

    expect(await extension.rpc({ type: 'allowSite', host: 'scriptlets.localhost' })).toMatchObject({
      ok: true,
    });
    await check(undefined);
    await extension.rpc({ type: 'removeAllowlistEntry', host: 'scriptlets.localhost' });
    await check(false);

    await extension.rpc({ type: 'setScriptlets', enabled: false });
    await check(undefined);
    await extension.rpc({ type: 'setScriptlets', enabled: true });
    await check(false);

    await extension.rpc({ type: 'setEnabled', enabled: false });
    await check(undefined);
    await extension.rpc({ type: 'setEnabled', enabled: true });
    await check(false);
  });

  test('регистрация переживает остановку service worker', async ({ extension, server }) => {
    await extension.stopServiceWorker();
    const { result } = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    expect(result.adsEnabled).toBe(false);
  });
});

test.describe('скриптлеты с доменами site.* и host>>', () => {
  const registeredOn = async (extension: ExtensionHandle, pattern: string): Promise<boolean> =>
    (await extension.evaluate(() => chrome.scripting.getRegisteredContentScripts(), 0)).some(
      (s) => s.id.includes('-dyn-') && (s.matches ?? []).includes(pattern),
    );

  test('entity: первый визит — через service worker, со второго — до скриптов страницы', async ({
    extension,
    server,
  }) => {
    const first = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    // Первый визит: бандл внедряется по запросу content script — возможно, после скриптов страницы.
    await expect
      .poll(() => first.page.evaluate(() => (window as { entityFlag?: boolean }).entityFlag))
      .toBe(true);
    // Хост запомнен, и бандл зарегистрирован на нём.
    await expect.poll(() => registeredOn(extension, '*://*.scriptlets.localhost/*')).toBe(true);
    const second = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    expect(second.result.entityFlag).toBe(true);
  });

  test('выражение вместо домена: первый визит — через service worker, дальше — регистрация', async ({
    extension,
    server,
  }) => {
    type Flags = Pick<ScriptletResult, 'patternFlag' | 'patternAdg'>;
    const flags = (page: Page) =>
      page.evaluate(() => {
        const { patternFlag, patternAdg } = window as Flags;
        return { patternFlag, patternAdg };
      });
    // Правила uBO «/^mirror\d+\.localhost$/##+js(…)» и AdGuard «[$domain=/…/]#%#//scriptlet(…)».
    const first = await openScriptletsPage(extension, server, 'mirror7.localhost');
    await expect.poll(() => flags(first.page)).toEqual({ patternFlag: true, patternAdg: true });
    await expect.poll(() => registeredOn(extension, '*://*.mirror7.localhost/*')).toBe(true);

    // Регистрация покрывает и поддомены, но вызовы выбирает бандл: «www» под выражение не подходит.
    const sub = await openScriptletsPage(extension, server, 'www.mirror7.localhost');
    expect(sub.result.genericFlag).toBe(true);
    expect(await flags(sub.page)).toEqual({});

    // Второй визит: значения готовы к первому скрипту страницы.
    const second = await openScriptletsPage(extension, server, 'mirror7.localhost');
    expect(second.result).toMatchObject({ patternFlag: true, patternAdg: true });
  });

  test('несколько бандлов entity на одном сайте: со второго визита работают все, в обоих мирах', async ({
    extension,
    server,
  }) => {
    const first = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    await expect
      .poll(() => first.page.evaluate(() => (window as { entityFlag?: boolean }).entityFlag))
      .toBe(true);
    // Запомнены и зарегистрированы три бандла: set и aopr в мире страницы, rc — в изолированном.
    await expect
      .poll(async () =>
        (await extension.evaluate(() => chrome.scripting.getRegisteredContentScripts(), 0))
          .filter((s) => (s.matches ?? []).includes('*://*.scriptlets.localhost/*'))
          .filter((s) => s.id.includes('-dyn-'))
          .map((s) => s.js?.[0])
          .sort(),
      )
      .toEqual([
        'scriptlets/ublock/isolated-dyn-remove-class.psl1.js',
        'scriptlets/ublock/main-dyn-abort-on-property-read.psl1.js',
        'scriptlets/ublock/main-dyn-set-constant.psl1.js',
      ]);

    // Второй визит: все три срабатывают до первого скрипта страницы.
    const { result } = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    expect(result.entityFlag).toBe(true);
    expect(result.entityTrap).toBe('threw');
    expect(result.bannerClass).toBe('banner');
  });

  test('entity на суффиксе из двух меток: бандл узнаёт длину суффикса от скрипта-помощника', async ({
    extension,
    server,
  }) => {
    // platform.localhost — публичный суффикс в списке сборки: сайт — scriptlets.platform.localhost.
    const host = 'scriptlets.platform.localhost';
    const first = await openScriptletsPage(extension, server, host);
    await expect
      .poll(() => first.page.evaluate(() => (window as { entityFlag?: boolean }).entityFlag))
      .toBe(true);
    // Помощник не оставляет следов в мире страницы.
    expect(await first.page.evaluate(() => '__rvvSuffixLabels' in window)).toBe(false);

    // Зарегистрирован вместе с помощником для суффикса из двух меток.
    await expect
      .poll(async () =>
        (await extension.evaluate(() => chrome.scripting.getRegisteredContentScripts(), 0))
          .filter((s) => (s.matches ?? []).includes(`*://*.${host}/*`))
          .map((s) => s.js?.[0]),
      )
      .toContain('scriptlets/ublock/main-dyn-set-constant.psl2.js');
    const second = await openScriptletsPage(extension, server, host);
    expect(second.result.entityFlag).toBe(true);
    expect(await second.page.evaluate(() => '__rvvSuffixLabels' in window)).toBe(false);
  });

  test('entity не действует на чужом поддомене с тем же именем', async ({ extension, server }) => {
    // company.localhost — обычный сайт; «scriptlets» у него — поддомен, а не сайт из «scriptlets.*».
    const { page, result } = await openScriptletsPage(
      extension,
      server,
      'scriptlets.company.localhost',
    );
    expect(result.entityFlag).toBeUndefined();
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => (window as { entityFlag?: boolean }).entityFlag)).toBe(
      undefined,
    );
    expect(await registeredOn(extension, '*://*.scriptlets.company.localhost/*')).toBe(false);
    // Общее правило для всех сайтов здесь работает как обычно.
    expect(result.genericFlag).toBe(true);
  });

  test('entity не внедряется на сайте из белого списка', async ({ extension, server }) => {
    await extension.rpc({ type: 'allowSite', host: 'scriptlets.localhost' });
    const { page } = await openScriptletsPage(extension, server, 'scriptlets.localhost');
    expect(await page.evaluate(() => (window as { entityFlag?: boolean }).entityFlag)).toBe(
      undefined,
    );
    expect(await registeredOn(extension, '*://*.scriptlets.localhost/*')).toBe(false);
  });

  test('host>>: во фреймах страниц этого хоста, но не на самой странице и не под другим сайтом', async ({
    extension,
    server,
  }) => {
    const flag = () => (window as { frameFlag?: boolean }).frameFlag;
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('frameparent.localhost')}/page.html`);
    const frame = page.frame({ url: /frame\.localhost/ });
    if (!frame) throw new Error('Фрейм не найден');
    await expect.poll(() => frame.evaluate(flag)).toBe(true);
    expect(await page.evaluate(flag)).toBeUndefined();
    await expect.poll(() => registeredOn(extension, '*://*.frame.localhost/*')).toBe(true);

    // Бандл зарегистрирован на frame.localhost, но под другим сайтом его правило не действует.
    const other = await extension.context.newPage();
    await other.goto(`${server.origin('site.localhost')}/page.html`);
    const otherFrame = other.frame({ url: /frame\.localhost/ });
    if (!otherFrame) throw new Error('Фрейм не найден');
    await otherFrame.waitForLoadState('load');
    await other.waitForTimeout(300);
    expect(await otherFrame.evaluate(flag)).toBeUndefined();
  });
});
