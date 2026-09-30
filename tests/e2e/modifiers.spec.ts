import { expect, test } from './helpers/extension.ts';

interface PlayerResult {
  ima: boolean;
  exceptedBlocked: boolean;
  vast: string;
  videoDuration: number;
  beaconPost: string;
  beaconGet: string;
}

test.describe('модификаторы сетевых фильтров', () => {
  test('реклама в плеере подменяется заглушками uBO: IMA SDK, пустой VAST, пустой преролл', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('site.localhost')}/player.html`);
    const result = await page.waitForFunction(
      () => (window as { __result?: PlayerResult }).__result,
    );
    const value = (await result.jsonValue()) as PlayerResult;

    // Скрипт IMA — заглушка из пакета: плеер видит API, но рекламы в нём нет.
    expect(value.ima).toBe(true);
    // Вместо рекламного VAST — пустой, как noop-vast3.xml у uBO.
    expect(value.vast.trim()).toBe('<VAST version="3.0"></VAST>');
    // Преролл — секундный пустой ролик из пакета.
    expect(value.videoDuration).toBeGreaterThan(0);
    for (const path of ['/ima3.js', '/vast.xml', '/preroll.mp4']) {
      expect(server.requested('player.localhost', path), path).toBe(false);
    }
    // @@…$redirect отменил подмену, но блокировка осталась.
    expect(value.exceptedBlocked).toBe(true);
    expect(server.requested('player.localhost', '/excepted.js')).toBe(false);
    // $method=post: POST заблокирован, GET — нет.
    expect(value.beaconPost).toBe('blocked');
    expect(value.beaconGet).toBe('sent');
    expect(server.requested('player.localhost', '/beacon', 'POST')).toBe(false);
    expect(server.requested('player.localhost', '/beacon', 'GET')).toBe(true);
  });

  test('$removeparam убирает параметр отслеживания из адреса страницы', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('site.localhost')}/page.html?utm_source=mail&id=7`);
    expect(new URL(page.url()).search).toBe('?id=7');
    const served = server.requests.filter((r) => r.path === '/page.html');
    expect(served.map((r) => r.search)).toEqual(['?id=7']);
  });

  test('$csp добавляет политику к ответу страницы: встроенный скрипт не выполняется', async ({
    extension,
    server,
  }) => {
    const page = await extension.context.newPage();
    await page.goto(`${server.origin('site.localhost')}/csp.html`);
    expect(await page.evaluate(() => (window as { __inlineRan?: boolean }).__inlineRan)).toBe(
      undefined,
    );
    // Без правила (другой хост) встроенный скрипт работает.
    await page.goto(`${server.origin('other.localhost')}/csp.html`);
    expect(await page.evaluate(() => (window as { __inlineRan?: boolean }).__inlineRan)).toBe(true);
  });
});
