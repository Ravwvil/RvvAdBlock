import { beforeEach, describe, expect, it } from 'vitest';
import { ENTITY_HOSTS_KEY } from '../../../src/shared/entity-rules.ts';
import type { UiResponse } from '../../../src/shared/messages.ts';
import {
  defaultSettings,
  RECONCILE_PENDING_KEY,
  SETTINGS_KEY,
  type Settings,
} from '../../../src/shared/settings.ts';
import { YOUTUBE_SCRIPT_ID } from '../../../src/shared/youtube.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from '../helpers/chrome-mock.ts';
import {
  DEFAULT_LIST_IDS as DEFAULT_IDS,
  defaultListsExcept as allExcept,
} from '../helpers/settings.ts';

let mock: ChromeMock;
let handle: (message: unknown, sender?: chrome.runtime.MessageSender) => Promise<UiResponse>;

const PAGE: chrome.runtime.MessageSender = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/popup/popup.html',
};
const CONTENT_SCRIPT: chrome.runtime.MessageSender = {
  id: 'test-extension-id',
  url: 'https://example.com/',
  tab: { id: 5 } as chrome.tabs.Tab,
};

beforeEach(async () => {
  mock = await installChromeMock({ enabledRulesets: [...DEFAULT_IDS] });
  // Прежние тесты описывают режим «везде, кроме белого списка»; режим по умолчанию — ниже.
  mock.state.storage[SETTINGS_KEY] = { ...defaultSettings(), mode: 'all' };
  const { handleUiRequest } = await import('../../../src/background/rpc.ts');
  const { createSerialQueue } = await import('../../../src/background/queue.ts');
  const queue = createSerialQueue();
  handle = (message, sender = PAGE) => handleUiRequest(message, sender, queue);
});

async function settingsOf(response: Promise<UiResponse>): Promise<Settings> {
  const result = await response;
  if (!result.ok) throw new Error(`Ожидался успех, получено ${result.error}`);
  return result.settings;
}

const stored = (): Settings => mock.state.storage[SETTINGS_KEY] as Settings;

describe('проверка отправителя и запроса', () => {
  it('изменения от content script отклоняются', async () => {
    await expect(handle({ type: 'setEnabled', enabled: false }, CONTENT_SCRIPT)).resolves.toEqual({
      ok: false,
      error: 'errorForbidden',
    });
    expect(mock.chrome.storage.local.set).not.toHaveBeenCalled();
  });

  it('запросы от другого расширения отклоняются', async () => {
    await expect(
      handle({ type: 'getSettings' }, { id: 'other', url: 'chrome-extension://other/x.html' }),
    ).resolves.toMatchObject({ ok: false, error: 'errorForbidden' });
  });

  it.each([
    { type: 'nope' },
    { type: 'setEnabled', enabled: 'yes' },
    { type: 'allowSite' },
    { type: 'setRulesetEnabled', id: 'unknown', enabled: true },
    { type: 'setYoutubeAds' },
    { type: 'setYoutubeFromLists', enabled: 1 },
    null,
    'getSettings',
  ])('некорректный запрос %j отклоняется', async (message) => {
    await expect(handle(message)).resolves.toEqual({ ok: false, error: 'errorBadRequest' });
  });
});

describe('глобальный выключатель', () => {
  it('выключение сохраняется, отключает rulesets, счётчик и делает иконку серой', async () => {
    const settings = await settingsOf(handle({ type: 'setEnabled', enabled: false }));
    expect(settings.enabled).toBe(false);
    expect(stored().enabled).toBe(false);
    expect(mock.state.enabledRulesets).toEqual([]);
    expect(mock.state.actionOptions).toEqual({ displayActionCountAsBadgeText: false });
    expect(JSON.stringify(mock.state.icon)).toContain('icon-off-16.png');
  });

  it('повторное включение возвращает выбранные списки', async () => {
    await handle({ type: 'setRulesetEnabled', id: 'ruadlist', enabled: false });
    await handle({ type: 'setEnabled', enabled: false });
    await handle({ type: 'setEnabled', enabled: true });
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('ruadlist'));
    expect(JSON.stringify(mock.state.icon)).toContain('/icons/icon-16.png');
  });
});

describe('белый список', () => {
  it('добавление сайта создаёт динамическое правило allowAllRequests', async () => {
    const settings = await settingsOf(handle({ type: 'allowSite', host: 'www.Example.com' }));
    expect(settings.allowlist).toEqual(['example.com']);
    expect(mock.state.dynamicRules).toEqual([
      {
        id: 1,
        priority: 100,
        action: { type: 'allowAllRequests' },
        condition: { requestDomains: ['example.com'], resourceTypes: ['main_frame'] },
      },
    ]);
  });

  it('несколько сайтов — одно правило с отсортированными доменами', async () => {
    await handle({ type: 'allowSite', host: 'b.com' });
    await handle({ type: 'allowSite', host: 'https://a.com/page' });
    expect(mock.state.dynamicRules).toHaveLength(1);
    expect(mock.state.dynamicRules[0]!.condition.requestDomains).toEqual(['a.com', 'b.com']);
  });

  it('некорректный домен отклоняется без изменений', async () => {
    await expect(handle({ type: 'allowSite', host: 'not a domain' })).resolves.toEqual({
      ok: false,
      error: 'errorInvalidHost',
    });
    expect(mock.chrome.storage.local.set).not.toHaveBeenCalled();
  });

  it('повторное добавление не дублирует запись', async () => {
    await handle({ type: 'allowSite', host: 'example.com' });
    const settings = await settingsOf(handle({ type: 'allowSite', host: 'example.com' }));
    expect(settings.allowlist).toEqual(['example.com']);
  });

  it('disallowSite снимает все записи, покрывающие хост', async () => {
    await handle({ type: 'allowSite', host: 'example.com' });
    await handle({ type: 'allowSite', host: 'shop.example.com' });
    await handle({ type: 'allowSite', host: 'other.org' });
    const settings = await settingsOf(handle({ type: 'disallowSite', host: 'shop.example.com' }));
    expect(settings.allowlist).toEqual(['other.org']);
    expect(mock.state.dynamicRules[0]!.condition.requestDomains).toEqual(['other.org']);
  });

  it('удаление последней записи удаляет динамическое правило', async () => {
    await handle({ type: 'allowSite', host: 'example.com' });
    await handle({ type: 'removeAllowlistEntry', host: 'example.com' });
    expect(mock.state.dynamicRules).toEqual([]);
    expect(stored().allowlist).toEqual([]);
  });
});

describe('встроенные списки', () => {
  it('выключение списка отключает его ruleset', async () => {
    const settings = await settingsOf(
      handle({ type: 'setRulesetEnabled', id: 'easyprivacy', enabled: false }),
    );
    expect(settings.rulesets.easyprivacy).toBe(false);
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('easyprivacy'));
  });
});

describe('скрипт для рекламы в плеере YouTube', () => {
  const registered = (): boolean =>
    mock.state.contentScripts.some((s) => s.id === YOUTUBE_SCRIPT_ID);

  it('выключение и включение снимают и возвращают регистрацию скрипта', async () => {
    await handle({ type: 'setEnabled', enabled: true });
    expect(registered()).toBe(true);
    const settings = await settingsOf(handle({ type: 'setYoutubeAds', enabled: false }));
    expect(settings.youtubeAds).toBe(false);
    expect(stored().youtubeAds).toBe(false);
    expect(registered()).toBe(false);
    await handle({ type: 'setYoutubeAds', enabled: true });
    expect(registered()).toBe(true);
  });

  it('правила из списков вместо встроенного скрипта: скрипт снимается и возвращается', async () => {
    await handle({ type: 'setEnabled', enabled: true });
    const settings = await settingsOf(handle({ type: 'setYoutubeFromLists', enabled: true }));
    expect(settings.youtubeFromLists).toBe(true);
    expect(stored().youtubeFromLists).toBe(true);
    expect(registered()).toBe(false);
    await handle({ type: 'setYoutubeFromLists', enabled: false });
    expect(registered()).toBe(true);
  });

  it('youtube.com в белом списке — скрипт на youtube.com не регистрируется', async () => {
    await handle({ type: 'allowSite', host: 'https://www.youtube.com/watch?v=x' });
    expect(mock.state.contentScripts[0]?.matches).toEqual(['*://*.youtube-nocookie.com/*']);
  });
});

describe('закрытие всплывающих окон', () => {
  it('переключатель сохраняется в настройках', async () => {
    const settings = await settingsOf(handle({ type: 'setPopups', enabled: false }));
    expect(settings.popups).toBe(false);
    expect(stored().popups).toBe(false);
    await handle({ type: 'setPopups', enabled: true });
    expect(stored().popups).toBe(true);
    await expect(handle({ type: 'setPopups' })).resolves.toEqual({
      ok: false,
      error: 'errorBadRequest',
    });
  });
});

describe('импорт настроек', () => {
  const imported = (patch: Partial<Settings> = {}): Settings => ({
    ...defaultSettings(),
    mode: 'selected',
    sites: ['anime.example'],
    allowlist: ['bank.example'],
    rulesets: { ...defaultSettings().rulesets, easyprivacy: false },
    popups: false,
    ...patch,
  });

  it('заменяет все настройки и сразу применяет их', async () => {
    await handle({ type: 'allowSite', host: 'old.example' });
    const settings = await settingsOf(handle({ type: 'importSettings', settings: imported() }));
    expect(settings).toEqual(imported());
    expect(stored()).toEqual(imported());
    // Режим «selected»: правило области действия — для всех, кроме включённых сайтов.
    expect(mock.state.dynamicRules).toEqual([
      expect.objectContaining({
        condition: expect.objectContaining({
          excludedRequestDomains: ['anime.example'],
        }) as unknown,
      }),
    ]);
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('easyprivacy'));
  });

  it('service worker нормализует настройки сам: лишнее отбрасывается', async () => {
    const dirty = {
      ...imported(),
      sites: ['WWW.Anime.example', 'не домен'],
      extra: true,
    } as unknown as Settings;
    const settings = await settingsOf(handle({ type: 'importSettings', settings: dirty }));
    expect(settings.sites).toEqual(['anime.example']);
    expect(settings).not.toHaveProperty('extra');
  });

  it('больше 5000 сайтов — ошибка, настройки не меняются', async () => {
    const sites = Array.from({ length: 5001 }, (_, i) => `s${i}.example`);
    await expect(
      handle({ type: 'importSettings', settings: imported({ sites }) }),
    ).resolves.toEqual({ ok: false, error: 'errorAllowlistFull' });
    expect(stored().sites).toEqual([]);
  });

  it.each([
    { type: 'importSettings' },
    { type: 'importSettings', settings: 'text' },
    // Неполный объект нормализация дополнила бы умолчаниями — все настройки сбросились бы.
    { type: 'importSettings', settings: {} },
    { type: 'importSettings', settings: { enabled: false } },
    { type: 'importSettings', settings: { enabled: false, sites: 'a.com' } },
  ])('некорректный запрос %j отклоняется', async (message) => {
    await expect(handle(message)).resolves.toEqual({ ok: false, error: 'errorBadRequest' });
  });

  it('настройки прежней версии без новых полей принимаются', async () => {
    const { mode, popups, ...old } = imported();
    const settings = await settingsOf(handle({ type: 'importSettings', settings: old }));
    expect(settings.popups).toBe(true);
    expect(settings.allowlist).toEqual(['bank.example']);
  });

  it('от content script не принимается', async () => {
    await expect(
      handle({ type: 'importSettings', settings: imported() }, CONTENT_SCRIPT),
    ).resolves.toEqual({ ok: false, error: 'errorForbidden' });
    expect(mock.chrome.storage.local.set).not.toHaveBeenCalled();
  });
});

describe('сбой сверки при изменении настроек', () => {
  it('ставит метку до записи и снимает после обновления правил Chrome', async () => {
    await handle({ type: 'allowSite', host: 'example.com' });
    const { session, local } = mock.chrome.storage;
    expect(session.set).toHaveBeenCalledWith({ [RECONCILE_PENDING_KEY]: true });
    expect(session.set).toHaveBeenCalledBefore(local.set);
    const apply = mock.chrome.declarativeNetRequest.updateDynamicRules;
    expect(local.set).toHaveBeenCalledBefore(apply);
    expect(apply).toHaveBeenCalledBefore(session.remove);
    expect(mock.state.session[RECONCILE_PENDING_KEY]).toBeUndefined();
  });

  it('отклонённый запрос не оставляет метку незавершённой сверки', async () => {
    await handle({ type: 'allowSite', host: 'bad host' });
    expect(mock.chrome.storage.session.set).not.toHaveBeenCalled();
  });

  it('настройки сохранены и возвращены с pending; метка в storage.session', async () => {
    // Файл шаблонов правил для entity не читается — шаг сверки с ним падает.
    mock.state.storage[ENTITY_HOSTS_KEY] = [['site.*', 'site.com']];
    servePackageFiles(
      new Map([
        ['entity-rules.json', undefined],
        ['scriptlets/meta.json', { bundles: [], dynamic: [], excludedHosts: [] }],
      ]),
    );
    const response = await handle({ type: 'allowSite', host: 'example.com' });
    expect(response).toMatchObject({ ok: true, pending: true });
    expect((response as { settings: Settings }).settings.allowlist).toEqual(['example.com']);
    expect(stored().allowlist).toEqual(['example.com']);
    expect(mock.state.session[RECONCILE_PENDING_KEY]).toBe(true);
  });

  it('успешная сверка снимает метку', async () => {
    mock.state.session[RECONCILE_PENDING_KEY] = true;
    await expect(handle({ type: 'allowSite', host: 'example.com' })).resolves.toMatchObject({
      ok: true,
      settings: { allowlist: ['example.com'] },
    });
    expect(mock.state.session[RECONCILE_PENDING_KEY]).toBeUndefined();
  });
});
