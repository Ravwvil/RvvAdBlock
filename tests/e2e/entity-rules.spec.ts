// Сетевые правила для entity-доменов («site.*» в $domain=): динамическое правило создаётся при
// первом визите на подходящий хост (фильтр — в фикстуре ublock.txt).
import { ENTITY_HOSTS_KEY, ENTITY_RULE_ID_BASE } from '../../src/shared/entity-rules.ts';
import { expect, openTestPage, test, type ExtensionHandle } from './helpers/extension.ts';

const entityRules = (extension: ExtensionHandle): Promise<chrome.declarativeNetRequest.Rule[]> =>
  extension.evaluate(
    async (base) =>
      (await chrome.declarativeNetRequest.getDynamicRules()).filter((rule) => rule.id >= base),
    ENTITY_RULE_ID_BASE,
  );

test.describe('сетевые правила для entity-доменов', () => {
  test('первый визит запоминает хост, со второго запрос блокируется', async ({
    extension,
    server,
  }) => {
    expect(await entityRules(extension)).toEqual([]);

    // На сайте, который под entity не подходит, фильтр не действует и правил не появляется.
    const other = await openTestPage(extension.context, server);
    expect(server.requested('entityad.localhost', '/ad.js')).toBe(true);
    await other.waitForTimeout(300);
    expect(await entityRules(extension)).toEqual([]);

    // Первый визит на entitysite.*: правило создаётся (сам запрос мог успеть пройти).
    const site = await openTestPage(extension.context, server, 'www.entitysite.localhost');
    // Точное равенство: Chrome возвращает правило ровно таким, каким оно задано, без добавленных
    // полей, — поэтому повторная сверка в service worker его не пересоздаёт.
    await expect
      .poll(() => entityRules(extension))
      .toEqual([
        {
          id: ENTITY_RULE_ID_BASE,
          priority: 1,
          action: { type: 'block' },
          condition: {
            urlFilter: '||entityad.localhost^',
            initiatorDomains: ['entitysite.localhost'],
            resourceTypes: ['script'],
          },
        },
      ]);
    expect(
      await extension.evaluate((key) => chrome.storage.local.get(key), ENTITY_HOSTS_KEY),
    ).toEqual({ [ENTITY_HOSTS_KEY]: [['entitysite.*', 'entitysite.localhost']] });

    // Со второго визита запрос блокируется; остальное на странице работает как прежде.
    server.reset();
    await site.reload();
    expect(server.requested('entityad.localhost', '/ad.js')).toBe(false);
    expect(server.requested('cdn.localhost', '/ok.js')).toBe(true);

    // На другом сайте тот же запрос по-прежнему проходит.
    server.reset();
    await other.reload();
    expect(server.requested('entityad.localhost', '/ad.js')).toBe(true);
  });

  test('site.* — сайт на любом публичном суффиксе, но не чужой поддомен с тем же именем', async ({
    extension,
    server,
  }) => {
    // company.localhost — обычный сайт, entitysite у него — поддомен: под «entitysite.*» не подходит.
    await openTestPage(extension.context, server, 'entitysite.company.localhost');
    expect(server.requested('entityad.localhost', '/ad.js')).toBe(true);
    // platform.localhost — публичный суффикс (как github.io): entitysite на нём — тот самый сайт.
    const site = await openTestPage(extension.context, server, 'www.entitysite.platform.localhost');
    await expect
      .poll(() => extension.evaluate((key) => chrome.storage.local.get(key), ENTITY_HOSTS_KEY))
      .toEqual({ [ENTITY_HOSTS_KEY]: [['entitysite.*', 'entitysite.platform.localhost']] });
    await expect.poll(async () => (await entityRules(extension)).length).toBe(1);

    server.reset();
    await site.reload();
    expect(server.requested('entityad.localhost', '/ad.js')).toBe(false);
  });

  test('правило живёт вместе со списком и переживает остановку service worker', async ({
    extension,
    server,
  }) => {
    const site = await openTestPage(extension.context, server, 'entitysite.localhost');
    await expect.poll(async () => (await entityRules(extension)).length).toBe(1);

    await extension.stopServiceWorker();
    server.reset();
    await site.reload();
    expect(server.requested('entityad.localhost', '/ad.js')).toBe(false);

    // Выключение списка убирает правило, включение — возвращает (хост остаётся запомненным).
    await extension.rpc({ type: 'setRulesetEnabled', id: 'ublock', enabled: false });
    expect(await entityRules(extension)).toEqual([]);
    server.reset();
    await site.reload();
    expect(server.requested('entityad.localhost', '/ad.js')).toBe(true);

    await extension.rpc({ type: 'setRulesetEnabled', id: 'ublock', enabled: true });
    expect(await entityRules(extension)).toHaveLength(1);

    // Белый список добавляет своё правило и не трогает правила для entity.
    await extension.rpc({ type: 'allowSite', host: 'other.localhost' });
    const all = await extension.evaluate(() => chrome.declarativeNetRequest.getDynamicRules(), 0);
    expect(all.map((rule) => rule.id).sort((a, b) => a - b)).toEqual([1, ENTITY_RULE_ID_BASE]);

    // Глобальное выключение убирает и их.
    await extension.rpc({ type: 'setEnabled', enabled: false });
    expect(await entityRules(extension)).toEqual([]);
  });
});
