// Динамические правила для entity-доменов: сверка с настройками и запоминание хостов на моке chrome.*.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ENTITY_HOSTS_KEY,
  ENTITY_RULE_ID_BASE,
  type EntityRulesFile,
} from '../../../src/shared/entity-rules.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../../src/shared/settings.ts';
import type * as EntityRulesModule from '../../../src/background/entity-rules.ts';
import { runNow } from '../helpers/queue.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from '../helpers/chrome-mock.ts';
import { allModeWith as settings } from '../helpers/settings.ts';

const FILE: EntityRulesFile = {
  blockCount: 1,
  templates: [
    {
      list: 'ublock',
      entities: ['fmovies.*'],
      field: 'initiatorDomains',
      rule: {
        priority: 1,
        action: { type: 'block' },
        condition: { urlFilter: '||ads.example^', resourceTypes: ['script'] },
      },
    },
    {
      list: 'easylist',
      entities: ['fmovies.*', 'kino.*'],
      field: 'initiatorDomains',
      rule: {
        priority: 2,
        action: { type: 'allow' },
        condition: { urlFilter: '||cdn.example^' },
      },
    },
  ],
};

let mock: ChromeMock;
let reconcile: (settings: Settings) => Promise<void>;
let handleEntityHost: typeof EntityRulesModule.handleEntityHost;

const sender = (url: string, tabUrl = url): chrome.runtime.MessageSender =>
  ({
    id: 'test-extension-id',
    url,
    frameId: url === tabUrl ? 0 : 5,
    documentId: 'doc-1',
    tab: { id: 7, url: tabUrl },
  }) as chrome.runtime.MessageSender;

const entityRuleIds = (): number[] =>
  mock.state.dynamicRules.map((rule) => rule.id).filter((id) => id >= ENTITY_RULE_ID_BASE);

async function setup(patch: Partial<Settings> = {}, hosts: unknown = undefined): Promise<void> {
  mock = await installChromeMock({
    storage: {
      [SETTINGS_KEY]: settings(patch),
      ...(hosts === undefined ? {} : { [ENTITY_HOSTS_KEY]: hosts }),
    },
  });
  servePackageFiles(
    new Map<string, unknown>([
      ['entity-rules.json', FILE],
      ['scriptlets/meta.json', { bundles: [], dynamic: [], excludedHosts: [] }],
    ]),
  );
  ({ reconcile } = await import('../../../src/background/reconcile.ts'));
  ({ handleEntityHost } = await import('../../../src/background/entity-rules.ts'));
}

describe('reconcile: правила для entity-доменов', () => {
  beforeEach(() => setup({}, [['fmovies.*', 'fmovies.to']]));

  it('создаёт правила для запомненных хостов рядом с правилом области действия', async () => {
    await reconcile(settings({ allowlist: ['trusted.com'] }));
    expect(mock.state.dynamicRules).toEqual([
      expect.objectContaining({ id: 1, action: { type: 'allowAllRequests' } }),
      {
        id: ENTITY_RULE_ID_BASE,
        priority: 1,
        action: { type: 'block' },
        condition: {
          urlFilter: '||ads.example^',
          resourceTypes: ['script'],
          initiatorDomains: ['fmovies.to'],
        },
      },
      {
        id: ENTITY_RULE_ID_BASE + 1,
        priority: 2,
        action: { type: 'allow' },
        condition: { urlFilter: '||cdn.example^', initiatorDomains: ['fmovies.to'] },
      },
    ]);
  });

  it('идемпотентен: без изменений не вызывает updateDynamicRules', async () => {
    await reconcile(settings());
    mock.chrome.declarativeNetRequest.updateDynamicRules.mockClear();
    await reconcile(settings());
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).not.toHaveBeenCalled();
  });

  it('изменение белого списка не трогает правила для entity, и наоборот', async () => {
    await reconcile(settings());
    mock.chrome.declarativeNetRequest.updateDynamicRules.mockClear();
    await reconcile(settings({ allowlist: ['trusted.com'] }));
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).toHaveBeenCalledTimes(1);
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).toHaveBeenCalledWith({
      removeRuleIds: [],
      addRules: [expect.objectContaining({ id: 1 })],
    });
    await reconcile(settings());
    expect(mock.state.dynamicRules.map((rule) => rule.id)).toEqual([
      ENTITY_RULE_ID_BASE,
      ENTITY_RULE_ID_BASE + 1,
    ]);
  });

  it('выключенный список убирает только свои правила; общий выключатель — все', async () => {
    await reconcile(settings());
    await reconcile(settings({ rulesets: { ...defaultSettings().rulesets, ublock: false } }));
    expect(entityRuleIds()).toEqual([ENTITY_RULE_ID_BASE + 1]);
    await reconcile(settings({ enabled: false }));
    expect(entityRuleIds()).toEqual([]);
    await reconcile(settings());
    expect(entityRuleIds()).toEqual([ENTITY_RULE_ID_BASE, ENTITY_RULE_ID_BASE + 1]);
  });

  it('изменившееся правило заменяется одним вызовом, остальные не трогаются', async () => {
    await reconcile(settings());
    // Расширение обновилось: прежнее правило с тем же id — от другого шаблона.
    mock.state.dynamicRules[0] = {
      id: ENTITY_RULE_ID_BASE,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: '||old.example^', initiatorDomains: ['fmovies.to'] },
    };
    mock.state.dynamicRules.push({
      id: ENTITY_RULE_ID_BASE + 9,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: '||gone.example^' },
    });
    mock.chrome.declarativeNetRequest.updateDynamicRules.mockClear();
    await reconcile(settings());
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).toHaveBeenCalledTimes(1);
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).toHaveBeenCalledWith({
      removeRuleIds: [ENTITY_RULE_ID_BASE + 9, ENTITY_RULE_ID_BASE],
      addRules: [expect.objectContaining({ id: ENTITY_RULE_ID_BASE })],
    });
    expect(entityRuleIds().sort()).toEqual([ENTITY_RULE_ID_BASE, ENTITY_RULE_ID_BASE + 1]);
  });

  it('порядок полей в ответе Chrome не считается изменением', async () => {
    await reconcile(settings());
    mock.state.dynamicRules = mock.state.dynamicRules.map((rule) => ({
      condition: Object.fromEntries(Object.entries(rule.condition).reverse()),
      action: rule.action,
      priority: rule.priority,
      id: rule.id,
    }));
    mock.chrome.declarativeNetRequest.updateDynamicRules.mockClear();
    await reconcile(settings());
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).not.toHaveBeenCalled();
  });
});

describe('handleEntityHost', () => {
  it('не сохраняет хост, если за время ожидания очереди защиту выключили', async () => {
    await setup();
    await handleEntityHost(sender('https://fmovies.to/'), async (task) => {
      await mock.chrome.storage.local.set({ [SETTINGS_KEY]: settings({ enabled: false }) });
      return task();
    });
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toBeUndefined();
    expect(entityRuleIds()).toEqual([]);
  });

  it('повторно использует список хостов до изменения в storage.local', async () => {
    await setup();
    const visit = () => handleEntityHost(sender('https://fmovies.to/'), runNow);
    await visit();
    await visit();
    const reads = () =>
      mock.chrome.storage.local.get.mock.calls.filter(([key]) => key === ENTITY_HOSTS_KEY);
    expect(reads()).toHaveLength(1);
    await mock.chrome.storage.local.remove(ENTITY_HOSTS_KEY);
    await visit();
    expect(reads()).toHaveLength(2);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toEqual([['fmovies.*', 'fmovies.to']]);
  });

  it('запоминает подходящий хост и создаёт правила', async () => {
    await setup();
    await handleEntityHost(sender('https://ww2.fmovies.to/film'), runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toEqual([['fmovies.*', 'fmovies.to']]);
    expect(entityRuleIds()).toEqual([ENTITY_RULE_ID_BASE, ENTITY_RULE_ID_BASE + 1]);
    expect(mock.state.dynamicRules[0]?.condition.initiatorDomains).toEqual(['fmovies.to']);
  });

  it('второй хост той же entity добавляется в то же правило', async () => {
    await setup({}, [['fmovies.*', 'fmovies.to']]);
    await reconcile(settings());
    await handleEntityHost(sender('https://fmovies.co.uk/'), runNow);
    expect(mock.state.dynamicRules.map((rule) => rule.condition.initiatorDomains)).toEqual([
      ['fmovies.co.uk', 'fmovies.to'],
      ['fmovies.co.uk', 'fmovies.to'],
    ]);
  });

  it('уже запомненный хост и хост без entity ничего не меняют', async () => {
    await setup({}, [['fmovies.*', 'fmovies.to']]);
    await handleEntityHost(sender('https://fmovies.to/'), runNow);
    await handleEntityHost(sender('https://other.org/'), runNow);
    expect(mock.chrome.storage.local.set).not.toHaveBeenCalled();
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).not.toHaveBeenCalled();
  });

  it('фрейм: запоминается хост фрейма, если защита активна во вкладке', async () => {
    await setup();
    await handleEntityHost(sender('https://kino.tv/embed', 'https://site.com/'), runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toEqual([['kino.*', 'kino.tv']]);
    // Шаблон uBlock для fmovies.* хостов не получил — правило только одно.
    expect(entityRuleIds()).toEqual([ENTITY_RULE_ID_BASE + 1]);
  });

  it('не запоминает, когда защита во вкладке не активна', async () => {
    await setup({ allowlist: ['fmovies.to'] });
    await handleEntityHost(sender('https://fmovies.to/'), runNow);
    await setup({ mode: 'selected', sites: [] });
    await handleEntityHost(sender('https://fmovies.to/'), runNow);
    await setup({ enabled: false });
    await handleEntityHost(sender('https://fmovies.to/'), runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toBeUndefined();

    await setup({ mode: 'selected', sites: ['fmovies.to'] });
    await handleEntityHost(sender('https://fmovies.to/'), runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toEqual([['fmovies.*', 'fmovies.to']]);
  });

  it('в окне инкогнито хост не запоминается и правило не создаётся', async () => {
    await setup();
    const base = sender('https://fmovies.to/');
    await handleEntityHost(
      { ...base, tab: { ...base.tab, incognito: true } as chrome.tabs.Tab },
      runNow,
    );
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toBeUndefined();
    expect(entityRuleIds()).toEqual([]);
  });

  it('страница, загруженная заранее: решает её сайт, а не адрес вкладки', async () => {
    await setup({ mode: 'selected', sites: ['fmovies.to'] });
    const prerendered = {
      ...sender('https://fmovies.to/', 'https://other.org/'),
      frameId: 9,
      documentLifecycle: 'prerender',
    } as chrome.runtime.MessageSender;
    await handleEntityHost(prerendered, runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toEqual([['fmovies.*', 'fmovies.to']]);
  });

  it('чужой поддомен с именем entity не запоминается, сайт на суффиксе из двух меток — да', async () => {
    await setup();
    await handleEntityHost(sender('https://fmovies.company.com/'), runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toBeUndefined();
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).not.toHaveBeenCalled();

    await handleEntityHost(sender('https://www.fmovies.pp.ua/'), runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toEqual([['fmovies.*', 'fmovies.pp.ua']]);
    expect(mock.state.dynamicRules.map((rule) => rule.condition.initiatorDomains)).toEqual([
      ['fmovies.pp.ua'],
      ['fmovies.pp.ua'],
    ]);
  });

  it('пара, запомненная прежней сборкой по неточному совпадению, правил не даёт', async () => {
    await setup({}, [
      ['fmovies.*', 'fmovies.company.com'],
      ['fmovies.*', 'fmovies.to'],
    ]);
    await reconcile(settings());
    expect(mock.state.dynamicRules.map((rule) => rule.condition.initiatorDomains)).toEqual([
      ['fmovies.to'],
      ['fmovies.to'],
    ]);
  });

  it('повреждённый список хостов в хранилище не мешает', async () => {
    await setup({}, 'мусор');
    await handleEntityHost(sender('https://fmovies.to/'), runNow);
    expect(mock.state.storage[ENTITY_HOSTS_KEY]).toEqual([['fmovies.*', 'fmovies.to']]);
  });
});
