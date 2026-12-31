import { readFileSync } from 'node:fs';
import { traceDynamicFilters, traceFilters } from '../../scripts/lib/trace-filters.ts';
import { ENTITY_HOSTS_KEY } from '../../src/shared/entity-rules.ts';
import {
  DIST_E2E,
  expect,
  launchExtension,
  openTestPage,
  removeProfileDir,
  tempProfileDir,
  test,
  type ExtensionHandle,
} from './helpers/extension.ts';

test('Chrome подтверждает объединённое правило для обоих хостов, но не соседнего', async ({
  extension,
  server,
}) => {
  const rulesetId = 'ublock';
  await expect.poll(() => extension.enabledRulesets()).toContain(rulesetId);
  const match = (host: string) =>
    extension.evaluate(
      async (request) =>
        (await chrome.declarativeNetRequest.testMatchOutcome(request)).matchedRules,
      {
        url: `${server.origin(host)}/probe.png`,
        initiator: server.origin('site.localhost'),
        type: 'image' as const,
      },
    );

  const [first] = await match('ublock.localhost');
  expect(first?.rulesetId).toBe(rulesetId);
  if (!first) throw new Error('В Chromium не сработало правило uBlock');
  expect(await match('rr-blocked.localhost')).toContainEqual(first);
  expect(await match('other.localhost')).not.toContainEqual(first);

  const entries = await traceFilters('e2e', { list: rulesetId, rule: first.ruleId });
  expect(entries.map((entry) => entry.text)).toEqual([
    '||ublock.localhost^',
    '||rr-blocked.localhost^',
  ]);
});

test('site.*: источники совпадают с DNR после перезапуска, инкогнито не добавляет хост', async ({
  server,
}) => {
  const host = 'www.entitysite.localhost';
  const privateHost = 'www.entitysite.platform.localhost';
  const [entry] = await traceDynamicFilters('e2e', [host]);
  if (!entry) throw new Error('В фикстурах нет шаблона entitysite.*');
  const lines = readFileSync(
    new URL('./fixtures/filters/ublock.txt', import.meta.url),
    'utf8',
  ).split(/\r?\n/);
  const text = '||entityad.localhost^$script,domain=entitysite.*';
  expect(entry).toMatchObject({
    list: 'ublock',
    sources: [{ line: lines.indexOf(text) + 1, text }],
    hosts: [{ host, entity: 'entitysite.*', domain: 'entitysite.localhost' }],
  });
  const verify = async (extension: ExtensionHandle) => {
    expect(await extension.dynamicRules()).toEqual([entry.rule]);
    expect(
      await extension.evaluate((key) => chrome.storage.local.get(key), ENTITY_HOSTS_KEY),
    ).toEqual({ [ENTITY_HOSTS_KEY]: [['entitysite.*', 'entitysite.localhost']] });
    const match = (site: string) =>
      extension.evaluate(
        async (request) =>
          (await chrome.declarativeNetRequest.testMatchOutcome(request)).matchedRules,
        {
          url: `${server.origin('entityad.localhost')}/ad.js`,
          initiator: server.origin(site),
          type: 'script' as const,
        },
      );
    const link = { rulesetId: entry.rulesetId, ruleId: entry.ruleId };
    expect(await match(host)).toContainEqual(link);
    expect(await match(privateHost)).not.toContainEqual(link);
  };
  const profile = tempProfileDir();
  try {
    const first = await launchExtension(DIST_E2E, profile);
    try {
      await openTestPage(first.context, server, host);
      await expect.poll(() => first.dynamicRules()).toEqual([entry.rule]);
      await verify(first);

      // Только во временном профиле. Смена доступа может перезапустить расширение.
      const details = await first.context.newPage();
      await details.goto(`chrome://extensions/?id=${first.extensionId}`);
      const toggle = details.locator('#allow-incognito cr-toggle');
      if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
      await expect(details.locator('#allow-incognito')).toHaveAttribute('checked', '');
    } finally {
      await first.context.close();
    }

    const second = await launchExtension(DIST_E2E, profile, { mode: 'preserve' });
    try {
      // До первого визита после перезапуска, чтобы открытие сайта не могло восстановить правило.
      await verify(second);
      server.reset();
      await openTestPage(second.context, server, host);
      expect(server.requested('entityad.localhost', '/ad.js')).toBe(false);
      expect(server.requested('cdn.localhost', '/ok.js')).toBe(true);

      expect(
        await second.evaluate(() => chrome.extension.isAllowedIncognitoAccess(), undefined),
      ).toBe(true);
      const url = `${server.origin(privateHost)}/page.html`;
      const windowId = await second.evaluate(async (url) => {
        const win = await chrome.windows.create({ incognito: true, url });
        if (!win?.incognito || win.id === undefined) throw new Error('Не открыто окно инкогнито');
        return win.id;
      }, url);
      // Скрытие доменного элемента подтверждает, что worker получил запрос этого документа.
      await expect
        .poll(() =>
          second.evaluate(
            async ({ windowId, url }) => {
              const [tab] = await chrome.tabs.query({ windowId, status: 'complete' });
              if (!tab?.incognito || tab.url !== url || tab.id === undefined) return null;
              const [frame] = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: () => getComputedStyle(document.querySelector('#entity-ad')!).display,
              });
              return frame?.result;
            },
            { windowId, url },
          ),
        )
        .toBe('none');
      expect(server.requested('entityad.localhost', '/ad.js')).toBe(true);
      await verify(second);
      await second.evaluate((id) => chrome.windows.remove(id), windowId);
      await verify(second);

      // Та же страница вне инкогнито расширяет существующее правило.
      await openTestPage(second.context, server, privateHost);
      const both = await traceDynamicFilters('e2e', [host, privateHost]);
      await expect.poll(() => second.dynamicRules()).toEqual(both.map(({ rule }) => rule));
    } finally {
      await second.context.close();
    }
  } finally {
    removeProfileDir(profile);
  }
});
