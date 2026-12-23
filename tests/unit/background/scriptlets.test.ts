import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import type { ScriptletsMeta } from '../../../src/shared/scriptlets.ts';
import { runNow } from '../helpers/queue.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from '../helpers/chrome-mock.ts';
import { allModeWith as settings } from '../helpers/settings.ts';
import { bundle, dynamicBundle } from '../helpers/scriptlets.ts';

const META: ScriptletsMeta = {
  bundles: [
    bundle('ublock', 'MAIN', 'set-constant', ['vk.com']),
    bundle('ublock', 'ISOLATED', 'remove-class', ['ok.ru']),
  ],
  dynamic: [dynamicBundle('ublock', 'MAIN', 'set-constant', ['fmovies.*'])],
  excludedHosts: [],
};

let mock: ChromeMock;
let reconcileScriptlets: (settings: Settings) => Promise<void>;

beforeEach(async () => {
  mock = await installChromeMock();
  mock.state.storage.settings = { ...defaultSettings(), mode: 'all' };
  servePackageFiles(new Map([['scriptlets/meta.json', META]]));
  ({ reconcileScriptlets } = await import('../../../src/background/scriptlets.ts'));
});

const ids = () => mock.state.contentScripts.map((s) => s.id).sort();

describe('reconcileScriptlets', () => {
  it('регистрирует бандлы включённых списков и идемпотентен', async () => {
    await reconcileScriptlets(settings());
    expect(ids()).toEqual([
      'rvv-sl-ublock-isolated-remove-class',
      'rvv-sl-ublock-main-set-constant',
    ]);
    mock.chrome.scripting.registerContentScripts.mockClear();
    await reconcileScriptlets(settings());
    expect(mock.chrome.scripting.registerContentScripts).not.toHaveBeenCalled();
    expect(mock.chrome.scripting.updateContentScripts).not.toHaveBeenCalled();
  });

  it('белый список обновляет только затронутые регистрации', async () => {
    await reconcileScriptlets(settings());
    await reconcileScriptlets(settings({ allowlist: ['m.vk.com'] }));
    expect(mock.chrome.scripting.updateContentScripts).toHaveBeenCalledTimes(1);
    const updated = mock.chrome.scripting.updateContentScripts.mock.calls[0]?.[0] ?? [];
    expect(updated.map((s) => s.id)).toEqual(['rvv-sl-ublock-main-set-constant']);
    expect(
      mock.state.contentScripts.find((s) => s.id.endsWith('set-constant'))?.excludeMatches,
    ).toEqual(['*://*.m.vk.com/*']);
  });

  it('снимает регистрации при выключении, не трогая чужие скрипты', async () => {
    mock.state.contentScripts.push({ id: 'youtube-player-ads', js: ['youtube.js'], matches: [] });
    await reconcileScriptlets(settings());
    await reconcileScriptlets(settings({ scriptlets: false }));
    expect(ids()).toEqual(['youtube-player-ads']);
    await reconcileScriptlets(settings());
    await reconcileScriptlets(
      settings({ rulesets: { ...defaultSettings().rulesets, ublock: false } }),
    );
    expect(ids()).toEqual(['youtube-player-ads']);
  });
});

describe('handleDynamicScriptlets', () => {
  const sender = (url: string, frameId = 0, tabUrl = url): chrome.runtime.MessageSender =>
    ({
      tab: { id: 7, url: tabUrl },
      frameId,
      documentId: 'doc-1',
      url,
    }) as chrome.runtime.MessageSender;

  it('не запоминает хост, если сайт попал в белый список за время ожидания', async () => {
    const { handleDynamicScriptlets } = await import('../../../src/background/scriptlets.ts');
    await handleDynamicScriptlets(sender('https://fmovies.to/'), async (task) => {
      await mock.chrome.storage.local.set({ settings: settings({ allowlist: ['fmovies.to'] }) });
      return task();
    });
    expect(mock.state.storage.scriptletHosts).toBeUndefined();
    expect(mock.state.contentScripts).toEqual([]);
  });

  it('внедряет бандл entity, запоминает хост и регистрирует бандл на нём', async () => {
    const { handleDynamicScriptlets } = await import('../../../src/background/scriptlets.ts');
    await handleDynamicScriptlets(sender('https://www.fmovies.to/film'), runNow);
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, documentIds: ['doc-1'] },
      // Перед бандлом — скрипт-помощник: у «www.fmovies.to» публичный суффикс из одной метки.
      files: [
        'scriptlets/ublock/main-dyn-set-constant.psl1.js',
        'scriptlets/ublock/main-dyn-set-constant.js',
      ],
      world: 'MAIN',
      injectImmediately: true,
    });
    expect(mock.state.storage.scriptletHosts).toEqual([
      ['rvv-sl-ublock-main-dyn-set-constant', 'www.fmovies.to'],
    ]);
    expect(
      mock.state.contentScripts.find((s) => s.id === 'rvv-sl-ublock-main-dyn-set-constant-s1'),
    ).toMatchObject({
      js: [
        'scriptlets/ublock/main-dyn-set-constant.psl1.js',
        'scriptlets/ublock/main-dyn-set-constant.js',
      ],
      matches: ['*://*.www.fmovies.to/*'],
    });

    // Второй визит: бандл уже зарегистрирован на хосте и сработал сам.
    mock.chrome.scripting.executeScript.mockClear();
    await handleDynamicScriptlets(sender('https://www.fmovies.to/other'), runNow);
    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('суффикс из двух меток — свой помощник; чужой поддомен с именем entity не трогается', async () => {
    const { handleDynamicScriptlets } = await import('../../../src/background/scriptlets.ts');
    await handleDynamicScriptlets(sender('https://fmovies.company.com/'), runNow);
    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(mock.state.storage.scriptletHosts).toBeUndefined();

    await handleDynamicScriptlets(sender('https://fmovies.pp.ua/film'), runNow);
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [
          'scriptlets/ublock/main-dyn-set-constant.psl2.js',
          'scriptlets/ublock/main-dyn-set-constant.js',
        ],
      }),
    );
    expect(mock.state.contentScripts.map((s) => s.id)).toContain(
      'rvv-sl-ublock-main-dyn-set-constant-s2',
    );
  });

  it('в окне инкогнито бандл внедряется, но хост не запоминается', async () => {
    const { handleDynamicScriptlets } = await import('../../../src/background/scriptlets.ts');
    const incognito = (): chrome.runtime.MessageSender => {
      const base = sender('https://www.fmovies.to/film');
      return { ...base, tab: { ...base.tab, incognito: true } as chrome.tabs.Tab };
    };
    await handleDynamicScriptlets(incognito(), runNow);
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    expect(mock.state.storage.scriptletHosts).toBeUndefined();
    expect(mock.state.contentScripts).toEqual([]);
    // При следующем визите — снова внедрение, как при первом.
    await handleDynamicScriptlets(incognito(), runNow);
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledTimes(2);
  });

  it('без подходящих ключей и на сайте из белого списка ничего не внедряет', async () => {
    const { handleDynamicScriptlets } = await import('../../../src/background/scriptlets.ts');
    await handleDynamicScriptlets(sender('https://other.org/'), runNow);
    expect(mock.chrome.storage.local.get).not.toHaveBeenCalledWith('scriptletHosts');
    await mock.chrome.storage.local.set({
      settings: { ...defaultSettings(), mode: 'all', allowlist: ['fmovies.to'] },
    });
    await handleDynamicScriptlets(sender('https://fmovies.to/'), runNow);
    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(mock.state.storage.scriptletHosts).toBeUndefined();
  });
});
