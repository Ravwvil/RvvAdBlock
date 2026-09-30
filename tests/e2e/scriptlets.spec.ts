import type { Page } from '@playwright/test';
import { expect, test, type ExtensionHandle } from './helpers/extension.ts';
import type { TestServer } from './helpers/server.ts';

interface ScriptletResult {
  adsEnabled?: boolean;
  adguardFlag?: boolean;
  trustedOk?: string;
  trustedFlag?: string;
  genericFlag?: boolean;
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
    expect(off.bannerClass).toBe('banner ad-class');

    // Другой сайт: только общее правило.
    const other = (await openScriptletsPage(extension, server, 'site.localhost')).result;
    expect(other.genericFlag).toBe(true);
    expect(other.adsEnabled).toBeUndefined();
    // На домене собственного скрипта (YouTube) скриптлеты списков не работают.
    const own = (await openScriptletsPage(extension, server, 'youtube.localhost')).result;
    expect(own.genericFlag).toBeUndefined();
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
