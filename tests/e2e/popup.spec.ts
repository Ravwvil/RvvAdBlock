// Popup: разбивка заблокированного по спискам. Настоящий getMatchedRules в автотесте недоступен:
// разрешение activeTab Chrome выдаёт только по нажатию на значок расширения. Поэтому ответ API
// подменяется, а проверяется то, как popup его разбирает и показывает.
import { expect, openTestPage, test } from './helpers/extension.ts';
import type { FiltersMeta } from '../../src/shared/filters-meta.ts';

type Match = chrome.declarativeNetRequest.MatchedRuleInfo;

test.describe('popup: что заблокировано на странице', () => {
  test('разбивка по спискам: только блокирующие правила, по убыванию', async ({
    extension,
    server,
  }) => {
    const site = await openTestPage(extension.context, server);
    const tabId = await extension.tabIdOf(site);
    const [meta, entityTitle] = await extension.evaluate(
      async () =>
        [
          (await (await fetch(chrome.runtime.getURL('filters-meta.json'))).json()) as FiltersMeta,
          chrome.i18n.getMessage('popupBlockedEntity'),
        ] as const,
      0,
    );
    const list = (id: string): FiltersMeta['lists'][number] => {
      const found = meta.lists.find((l) => l.id === id);
      if (!found) throw new Error(`Нет списка ${id}`);
      return found;
    };
    expect(meta.entityRules.blockMaxId).toBeGreaterThanOrEqual(meta.entityRules.firstId);
    const match = (rulesetId: string, ruleId: number): Match => ({
      rule: { rulesetId, ruleId },
      tabId,
      timeStamp: Date.now(),
    });
    const matches: Match[] = [
      match('easylist', 1),
      match('easylist', 1),
      match('ruadlist', 1),
      match('ruadlist', 1),
      match('ruadlist', list('ruadlist').blockMaxId),
      match('_dynamic', meta.entityRules.firstId),
      // Не блокировки: исключение из списка и правило области действия защиты.
      match('easylist', list('easylist').blockMaxId + 1),
      match('_dynamic', 1),
    ];

    const popup = await extension.context.newPage();
    await popup.addInitScript((rulesMatchedInfo) => {
      chrome.declarativeNetRequest.getMatchedRules = () => Promise.resolve({ rulesMatchedInfo });
    }, matches);
    await popup.goto(`chrome-extension://${extension.extensionId}/popup/popup.html?tabId=${tabId}`);
    await expect(popup.locator('#blocked-count')).toHaveText('6');
    const details = popup.locator('#blocked-details');
    await expect(details).toBeVisible();
    // Разбивка свёрнута, пока её не раскрыли.
    await expect(popup.locator('#blocked-lists')).toBeHidden();
    await details.locator('summary').click();
    await expect(popup.locator('#blocked-lists li')).toHaveText([
      `${list('ruadlist').title}3`,
      `${list('easylist').title}2`,
      `${entityTitle}1`,
    ]);
  });

  test('подробнее о сайте: правила скрытия и скриптлеты, написанные именно для него', async ({
    extension,
    server,
  }) => {
    const [cosmeticLabel, scriptletsLabel] = await extension.evaluate(
      () =>
        [
          chrome.i18n.getMessage('popupSiteCosmetic'),
          chrome.i18n.getMessage('popupSiteScriptlets'),
        ] as const,
      0,
    );
    /** Popup для страницы сайта host. */
    const popupFor = async (host: string, path = '/page.html') => {
      const site = await extension.context.newPage();
      await site.goto(`${server.origin(host)}${path}`);
      const tabId = await extension.tabIdOf(site);
      const popup = await extension.context.newPage();
      await popup.goto(
        `chrome-extension://${extension.extensionId}/popup/popup.html?tabId=${tabId}`,
      );
      return popup;
    };

    // Одно правило скрытия для сайта (site.localhost##.site-only-ad); общие правила не в счёт.
    const withRule = await popupFor('site.localhost');
    await withRule.locator('#site-details summary').click();
    await expect(withRule.locator('#site-details-list li')).toHaveText([`${cosmeticLabel}1`]);

    // Скриптлеты из правил хоста и правил «scriptlets.*», из двух списков — каждый один раз.
    const withScriptlets = await popupFor('scriptlets.localhost', '/scriptlets.html');
    await withScriptlets.locator('#site-details summary').click();
    await expect(withScriptlets.locator('#site-details-list li')).toHaveText([
      `${scriptletsLabel}9`,
      'abort-on-property-read, json-prune, json-prune-fetch-response, m3u-prune, ' +
        'prevent-element-src-loading, remove-class, set-constant, trusted-set-constant, xml-prune',
    ]);

    // Для сайта в списках ничего нет — блока нет.
    const plain = await popupFor('other.localhost');
    await expect(plain.locator('#site-details')).toBeHidden();

    // На сайте из белого списка расширение ничего не делает.
    await extension.rpc({ type: 'allowSite', host: 'scriptlets.localhost' });
    const allowed = await popupFor('scriptlets.localhost', '/scriptlets.html');
    await expect(allowed.locator('#site-details')).toBeHidden();
  });

  test('ничего не заблокировано или число недоступно — разбивки нет', async ({
    extension,
    server,
  }) => {
    const site = await openTestPage(extension.context, server);
    const tabId = await extension.tabIdOf(site);
    const url = `chrome-extension://${extension.extensionId}/popup/popup.html?tabId=${tabId}`;

    const empty = await extension.context.newPage();
    await empty.addInitScript(() => {
      chrome.declarativeNetRequest.getMatchedRules = () =>
        Promise.resolve({ rulesMatchedInfo: [] });
    });
    await empty.goto(url);
    await expect(empty.locator('#blocked-count')).toHaveText('0');
    await expect(empty.locator('#blocked-details')).toBeHidden();

    const failed = await extension.context.newPage();
    await failed.addInitScript(() => {
      chrome.declarativeNetRequest.getMatchedRules = () => Promise.reject(new Error('нет доступа'));
    });
    await failed.goto(url);
    await expect(failed.locator('#blocked-count')).toHaveText('—');
    await expect(failed.locator('#blocked-details')).toBeHidden();
  });
});
