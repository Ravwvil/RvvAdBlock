// Режим «только на выбранных сайтах» (по умолчанию): где защита действует и что при этом
// регистрируется. Режим «везде, кроме белого списка» покрыт остальными тестами.
import { beforeEach, describe, expect, it } from 'vitest';
import type { SerialQueue } from '../../src/background/queue.ts';
import { isSiteProtected, restrictToSites, type SiteScope } from '../../src/shared/site-scope.ts';
import type { UiResponse } from '../../src/shared/messages.ts';
import {
  isRegisteredHost,
  scriptletRegistrations,
  staticBundlesFor,
  type ScriptletsMeta,
} from '../../src/shared/scriptlets.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../src/shared/settings.ts';
import { youtubeScript } from '../../src/shared/youtube.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from './helpers/chrome-mock.ts';
import { TEST_PSL } from './helpers/psl.ts';

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...defaultSettings(), ...patch });

const META: ScriptletsMeta = {
  bundles: [
    {
      id: 'rvv-sl-ublock-main-set-constant',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-set-constant.js',
      hosts: ['vk.com', 'yandex.ru', 'player.io'],
    },
    {
      id: 'rvv-sl-ublock-main-all',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-all.js',
      hosts: ['*'],
    },
    {
      id: 'rvv-sl-easyprivacy-isolated-remove-class',
      list: 'easyprivacy',
      world: 'ISOLATED',
      file: 'scriptlets/easyprivacy/isolated-remove-class.js',
      hosts: ['ok.ru'],
    },
  ],
  dynamic: [
    {
      id: 'rvv-sl-ublock-main-dyn-set-constant',
      list: 'ublock',
      world: 'MAIN',
      file: 'scriptlets/ublock/main-dyn-set-constant.js',
      keys: ['fmovies.*'],
      scriptlet: 'set-constant',
    },
  ],
  excludedHosts: [],
};

describe('isSiteProtected', () => {
  const scope = (patch: Partial<SiteScope> = {}): SiteScope => ({
    enabled: true,
    mode: 'selected',
    sites: ['example.com'],
    allowlist: ['example.com'],
    ...patch,
  });

  it('режим «selected»: только сайты из списка и их поддомены', () => {
    expect(isSiteProtected(scope(), 'example.com')).toBe(true);
    expect(isSiteProtected(scope(), 'www.example.com')).toBe(true);
    expect(isSiteProtected(scope(), 'other.org')).toBe(false);
    expect(isSiteProtected(scope(), 'notexample.com')).toBe(false);
    expect(isSiteProtected(scope({ sites: [] }), 'example.com')).toBe(false);
    // Адрес вкладки неизвестен или это не http(s).
    expect(isSiteProtected(scope(), null)).toBe(false);
  });

  it('режим «all»: везде, кроме белого списка', () => {
    expect(isSiteProtected(scope({ mode: 'all' }), 'other.org')).toBe(true);
    expect(isSiteProtected(scope({ mode: 'all' }), 'www.example.com')).toBe(false);
    expect(isSiteProtected(scope({ mode: 'all' }), null)).toBe(true);
  });

  it('расширение выключено — защиты нет нигде', () => {
    expect(isSiteProtected(scope({ enabled: false }), 'example.com')).toBe(false);
    expect(isSiteProtected(scope({ enabled: false, mode: 'all' }), 'other.org')).toBe(false);
  });
});

describe('restrictToSites', () => {
  it('оставляет хосты внутри включённых сайтов; для родительского хоста берёт сам сайт', () => {
    const hosts = ['yandex.ru', 'mail.yandex.ru', 'vk.com', 'a.b.example.com'];
    expect(restrictToSites(hosts, ['music.yandex.ru'])).toEqual(['music.yandex.ru']);
    expect(restrictToSites(hosts, ['yandex.ru'])).toEqual(['mail.yandex.ru', 'yandex.ru']);
    expect(restrictToSites(hosts, ['example.com', 'vk.com'])).toEqual([
      'a.b.example.com',
      'vk.com',
    ]);
    expect(restrictToSites(hosts, ['other.org'])).toEqual([]);
    expect(restrictToSites(hosts, [])).toEqual([]);
  });
});

describe('регистрация скриптлетов в режиме «selected»', () => {
  const matchesOf = (s: Settings) =>
    Object.fromEntries(scriptletRegistrations(META, s, [], TEST_PSL).map((r) => [r.id, r.matches]));

  it('список сайтов пуст — ни одной регистрации', () => {
    expect(scriptletRegistrations(META, settings(), [], TEST_PSL)).toEqual([]);
  });

  it('шаблоны — только для включённых сайтов; общий бандл — тоже только для них', () => {
    expect(matchesOf(settings({ sites: ['music.yandex.ru', 'vk.com'] }))).toEqual({
      'rvv-sl-ublock-main-set-constant': ['*://*.music.yandex.ru/*', '*://*.vk.com/*'],
      'rvv-sl-ublock-main-all': ['*://*.music.yandex.ru/*', '*://*.vk.com/*'],
    });
    // Бандл списка, у которого нет правил для включённых сайтов, не регистрируется вовсе.
    expect(Object.keys(matchesOf(settings({ sites: ['example.com'] })))).toEqual([
      'rvv-sl-ublock-main-all',
    ]);
  });

  it('белый список в этом режиме не участвует', () => {
    const [first] = scriptletRegistrations(
      META,
      settings({ sites: ['vk.com'], allowlist: ['vk.com'] }),
      [],
      TEST_PSL,
    );
    expect(first?.matches).toEqual(['*://*.vk.com/*']);
    expect(first?.excludeMatches).toEqual([]);
  });

  it('запомненный хост entity регистрируется, только если он на включённом сайте', () => {
    const learned = [
      ['rvv-sl-ublock-main-dyn-set-constant', 'www.fmovies.to'],
      ['rvv-sl-ublock-main-dyn-set-constant', 'fmovies.cc'],
    ] as const;
    const dyn = scriptletRegistrations(
      META,
      settings({ sites: ['fmovies.to'] }),
      learned,
      TEST_PSL,
    ).find((r) => r.id === 'rvv-sl-ublock-main-dyn-set-constant-s1');
    expect(dyn?.matches).toEqual(['*://*.www.fmovies.to/*']);
  });

  it('isRegisteredHost и staticBundlesFor: фрейм другого сайта во включённой вкладке', () => {
    const s = settings({ sites: ['kino.example'] });
    expect(isRegisteredHost(s, 'www.kino.example')).toBe(true);
    expect(isRegisteredHost(s, 'cdn.player.io')).toBe(false);
    expect(isRegisteredHost(settings({ mode: 'all' }), 'cdn.player.io')).toBe(true);
    // Для хоста плеера: его бандл и общий; бандл выключенного списка не берётся.
    expect(staticBundlesFor(META, s, 'cdn.player.io').map((b) => b.id)).toEqual([
      'rvv-sl-ublock-main-set-constant',
      'rvv-sl-ublock-main-all',
    ]);
    const noUblock = settings({ rulesets: { ...defaultSettings().rulesets, ublock: false } });
    expect(staticBundlesFor(META, noUblock, 'ok.ru').map((b) => b.id)).toEqual([
      'rvv-sl-easyprivacy-isolated-remove-class',
    ]);
    expect(staticBundlesFor(META, settings({ scriptlets: false }), 'vk.com')).toEqual([]);
    expect(staticBundlesFor({ ...META, excludedHosts: ['player.io'] }, s, 'cdn.player.io')).toEqual(
      [],
    );
  });
});

describe('скрипт YouTube в режиме «selected»', () => {
  it('регистрируется, только если YouTube или его поддомен включён', () => {
    expect(youtubeScript(settings())).toBeNull();
    expect(youtubeScript(settings({ sites: ['example.com'] }))).toBeNull();
    expect(youtubeScript(settings({ sites: ['youtube.com'] }))).toMatchObject({
      matches: ['*://*.youtube.com/*'],
      excludeMatches: [],
      world: 'MAIN',
    });
    expect(youtubeScript(settings({ sites: ['music.youtube.com'] }))?.matches).toEqual([
      '*://*.music.youtube.com/*',
    ]);
    expect(youtubeScript(settings({ sites: ['youtube.com'], youtubeAds: false }))).toBeNull();
  });
});

describe('service worker в режиме «selected»', () => {
  let mock: ChromeMock;
  let handle: (message: unknown) => Promise<UiResponse>;
  const PAGE: chrome.runtime.MessageSender = {
    id: 'test-extension-id',
    url: 'chrome-extension://test-extension-id/popup/popup.html',
  };
  const stored = (): Settings => mock.state.storage[SETTINGS_KEY] as Settings;
  const document = (
    url: string,
    tabUrl = url,
    frameId = url === tabUrl ? 0 : 3,
  ): chrome.runtime.MessageSender =>
    ({
      id: 'test-extension-id',
      url,
      frameId,
      documentId: 'doc-1',
      tab: { id: 7, url: tabUrl },
    }) as chrome.runtime.MessageSender;
  const now = (task: () => Promise<void>): Promise<void> => task();

  beforeEach(async () => {
    mock = await installChromeMock();
    servePackageFiles(new Map([['scriptlets/meta.json', META]]));
    const { handleUiRequest } = await import('../../src/background/rpc.ts');
    const { createSerialQueue } = await import('../../src/background/queue.ts');
    const queue: SerialQueue = createSerialQueue();
    handle = (message) => handleUiRequest(message, PAGE, queue);
  });

  it('по умолчанию правила списков не действуют ни в одной вкладке', async () => {
    await handle({ type: 'setEnabled', enabled: true });
    expect(mock.state.dynamicRules).toEqual([
      {
        id: 1,
        priority: 100,
        action: { type: 'allowAllRequests' },
        condition: { resourceTypes: ['main_frame'] },
      },
    ]);
    expect(mock.state.contentScripts).toEqual([]);
  });

  it('enableSite включает сайт: он исключается из правила, скрипты регистрируются для него', async () => {
    await handle({ type: 'enableSite', host: 'https://www.vk.com/feed' });
    await handle({ type: 'enableSite', host: 'youtube.com' });
    expect(stored().sites).toEqual(['vk.com', 'youtube.com']);
    expect(mock.state.dynamicRules[0]?.condition).toEqual({
      excludedRequestDomains: ['vk.com', 'youtube.com'],
      resourceTypes: ['main_frame'],
    });
    expect(
      Object.fromEntries(mock.state.contentScripts.map((s) => [s.id, s.matches])),
    ).toMatchObject({
      'rvv-sl-ublock-main-set-constant': ['*://*.vk.com/*'],
      'youtube-player-ads': ['*://*.youtube.com/*'],
    });
  });

  it('disableSite снимает записи, покрывающие хост; removeSiteEntry — одну запись', async () => {
    await handle({ type: 'enableSite', host: 'vk.com' });
    await handle({ type: 'enableSite', host: 'm.vk.com' });
    await handle({ type: 'enableSite', host: 'ok.ru' });
    await handle({ type: 'removeSiteEntry', host: 'ok.ru' });
    expect(stored().sites).toEqual(['m.vk.com', 'vk.com']);
    await handle({ type: 'disableSite', host: 'm.vk.com' });
    expect(stored().sites).toEqual([]);
    expect(mock.state.dynamicRules[0]?.condition).toEqual({ resourceTypes: ['main_frame'] });
    expect(mock.state.contentScripts).toEqual([]);
  });

  it('setMode переключает режим: белый список и список сайтов не смешиваются', async () => {
    await handle({ type: 'enableSite', host: 'vk.com' });
    await handle({ type: 'allowSite', host: 'ok.ru' });
    await handle({ type: 'setMode', mode: 'all' });
    expect(stored()).toMatchObject({ mode: 'all', sites: ['vk.com'], allowlist: ['ok.ru'] });
    expect(mock.state.dynamicRules[0]?.condition).toEqual({
      requestDomains: ['ok.ru'],
      resourceTypes: ['main_frame'],
    });
    await handle({ type: 'setMode', mode: 'selected' });
    expect(mock.state.dynamicRules[0]?.condition).toEqual({
      excludedRequestDomains: ['vk.com'],
      resourceTypes: ['main_frame'],
    });
    await expect(handle({ type: 'setMode', mode: 'everywhere' })).resolves.toEqual({
      ok: false,
      error: 'errorBadRequest',
    });
  });

  it('скриптлеты: фрейму другого сайта во включённой вкладке бандлы внедряются, хост не запоминается', async () => {
    mock.state.storage[SETTINGS_KEY] = settings({ sites: ['kino.example'] });
    const { handleDynamicScriptlets } = await import('../../src/background/scriptlets.ts');
    await handleDynamicScriptlets(
      document('https://cdn.player.io/embed', 'https://kino.example/film'),
      now,
    );
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, documentIds: ['doc-1'] },
      files: ['scriptlets/ublock/main-set-constant.js', 'scriptlets/ublock/main-all.js'],
      world: 'MAIN',
      injectImmediately: true,
    });
    expect(mock.state.storage.scriptletHosts).toBeUndefined();

    // Сам включённый сайт: его бандлы зарегистрированы, внедрять нечего.
    mock.chrome.scripting.executeScript.mockClear();
    await handleDynamicScriptlets(document('https://kino.example/film'), now);
    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('скриптлеты: во вкладке невключённого сайта ничего не внедряется', async () => {
    mock.state.storage[SETTINGS_KEY] = settings({ sites: ['kino.example'] });
    const { handleDynamicScriptlets } = await import('../../src/background/scriptlets.ts');
    await handleDynamicScriptlets(document('https://www.fmovies.to/film'), now);
    await handleDynamicScriptlets(
      document('https://kino.example/embed', 'https://other.org/page'),
      now,
    );
    expect(mock.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('скриптлеты: бандл entity на включённом сайте внедряется и запоминается', async () => {
    mock.state.storage[SETTINGS_KEY] = settings({ sites: ['fmovies.to'] });
    const { handleDynamicScriptlets } = await import('../../src/background/scriptlets.ts');
    await handleDynamicScriptlets(document('https://www.fmovies.to/film'), now);
    expect(mock.chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    expect(mock.state.storage.scriptletHosts).toEqual([
      ['rvv-sl-ublock-main-dyn-set-constant', 'www.fmovies.to'],
    ]);
  });
});
