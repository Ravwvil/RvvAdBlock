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
