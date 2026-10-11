import { expect, openTestPage, test } from './helpers/extension.ts';

test.describe('сетевая блокировка', () => {
  test('$header: ответ блокируется по заголовку — по имени и по значению', async ({
    extension,
    server,
  }) => {
    const page = await openTestPage(extension.context, server);
    /** Загрузился ли скрипт с hdr.localhost, в ответе которого есть заголовок header. */
    const loads = (header: string): Promise<boolean> =>
      page.evaluate(
        (src) =>
          new Promise<boolean>((resolve) => {
            const script = document.createElement('script');
            script.onload = () => resolve(true);
            script.onerror = () => resolve(false);
            script.src = src;
            document.head.append(script);
          }),
        `${server.origin('hdr.localhost')}/hdr.js?h=${encodeURIComponent(header)}`,
      );
    expect(await loads('')).toBe(true);
    expect(await loads('x-other:1')).toBe(true);
    // header=x-ad-node — достаточно, что заголовок есть.
    expect(await loads('x-ad-node:1')).toBe(false);
    // header=X-Ad-Kind:pop* — маска значения.
    expect(await loads('x-ad-kind:popunder')).toBe(false);
    expect(await loads('x-ad-kind:banner')).toBe(true);
    // header=x-ad-mark:~safe — любое значение, кроме этого.
    expect(await loads('x-ad-mark:other')).toBe(false);
    expect(await loads('x-ad-mark:safe')).toBe(true);
  });

  test('блокирует рекламные и трекинговые запросы, пропускает остальные', async ({
    extension,
    server,
  }) => {
    const page = await openTestPage(extension.context, server);

    // Блокируются: $third-party, путь, EasyPrivacy, regex, IDN-домен, реклама во фрейме,
    // правила AdGuard Russian, uBlock filters (из развёрнутого !#include) и Quick fixes (из !#if).
    const blocked: [string, string][] = [
      ['ads.localhost', '/ad.js'],
      ['cdn.localhost', '/img/banner-ad.png'],
      ['tracker.localhost', '/pixel/track.gif'],
      ['cdn.localhost', '/regex-ad-123.js'],
      ['xn--80aanufhx.localhost', '/idn.js'],
      ['ads.localhost', '/frame-ad.js'],
      ['adguard.localhost', '/ad.js'],
      ['ublock.localhost', '/ad.js'],
      ['fixes.localhost', '/ad.js'],
      // Списки, включаемые из общего лимита Chrome, и включённые в манифесте — по скрипту на каждый.
      ['lists.localhost', '/ublockunbreak.js'],
      ['lists.localhost', '/ublockprivacy.js'],
      ['lists.localhost', '/rucounters.js'],
      ['lists.localhost', '/adguardtracking.js'],
      ['lists.localhost', '/adguardbase.js'],
      // Хост заблокирован всегда: $redirect-rule подменяет скрипт заглушкой, запроса нет.
      ['rr-blocked.localhost', '/tag.js'],
    ];
    // Проходят: сама страница, фрейм, обычный скрипт, исключение @@ из списка и правило
    // из ветви !#else (для других платформ).
    const allowed: [string, string][] = [
      ['site.localhost', '/page.html'],
      ['frame.localhost', '/frame.html'],
      ['cdn.localhost', '/ok.js'],
      ['ads.localhost', '/allowed-by-list.js'],
      ['other-platform.localhost', '/ok.js'],
      // $redirect-rule без блокировки ничего не подменяет: ни значок вида sprite.svg#name
      // (правило «*.svg#» из списка uBO), ни скрипт с хоста, который никто не блокирует.
      ['cdn.localhost', '/sprite.svg'],
      ['rr-free.localhost', '/lib.js'],
      // Фильтр с $domain=entitysite.* на этом сайте не действует.
      ['entityad.localhost', '/ad.js'],
      // Списки, выключенные по умолчанию (включение — в toggles.spec.ts).
      ['lists.localhost', '/adguardurltracking.js'],
      ['lists.localhost', '/adguardmobile.js'],
    ];
    for (const [host, path] of blocked) {
      expect(server.requested(host, path), `${host}${path} должен быть заблокирован`).toBe(false);
    }
    for (const [host, path] of allowed) {
      expect(server.requested(host, path), `${host}${path} не должен блокироваться`).toBe(true);
    }
    const loaded = await page.evaluate(() => (self as { __loaded?: string[] }).__loaded ?? []);
    expect(loaded.sort()).toEqual([
      'ads.localhost/allowed-by-list.js',
      'cdn.localhost/ok.js',
      'entityad.localhost/ad.js',
      'lists.localhost/adguardmobile.js',
      'lists.localhost/adguardurltracking.js',
      'other-platform.localhost/ok.js',
      'rr-free.localhost/lib.js',
    ]);
  });

  test('$third-party не блокирует тот же домен как first-party', async ({ extension, server }) => {
    await openTestPage(extension.context, server, 'ads.localhost');
    expect(server.requested('ads.localhost', '/ad.js')).toBe(true);
    // Правило без $third-party блокирует и first-party.
    expect(server.requested('cdn.localhost', '/img/banner-ad.png')).toBe(false);
  });
});
