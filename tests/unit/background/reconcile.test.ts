import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ENTITY_HOSTS_KEY, ENTITY_RULE_ID_BASE } from '../../../src/shared/entity-rules.ts';
import { FILTER_LIST_IDS, type FilterListId } from '../../../src/shared/filter-lists.ts';
import { NO_ROOM_KEY, watchFailedRulesets } from '../../../src/shared/rulesets-status.ts';
import type { Settings } from '../../../src/shared/settings.ts';
import { YOUTUBE_SCRIPT_ID } from '../../../src/shared/youtube.ts';
import { installChromeMock, servePackageFiles, type ChromeMock } from '../helpers/chrome-mock.ts';
import {
  allModeWith as settings,
  DEFAULT_LIST_IDS as DEFAULT_IDS,
  defaultListsExcept as allExcept,
} from '../helpers/settings.ts';

let mock: ChromeMock;
let reconcile: (settings: Settings) => Promise<void>;

async function setup(enabledRulesets: string[]): Promise<void> {
  mock = await installChromeMock({ enabledRulesets });
  ({ reconcile } = await import('../../../src/background/reconcile.ts'));
}

/** Списки по умолчанию, кроме перечисленных. */
const rulesetsWithout = (...off: FilterListId[]): Settings['rulesets'] =>
  Object.fromEntries(
    FILTER_LIST_IDS.map((id) => [id, DEFAULT_IDS.includes(id) && !off.includes(id)]),
  ) as Record<FilterListId, boolean>;

describe('reconcile: шаги независимы', () => {
  it('пустой список сайтов и нет запомненных хостов — очищает старые правила без чтения пакета', async () => {
    await setup([]);
    mock.state.dynamicRules.push({
      id: ENTITY_RULE_ID_BASE,
      action: { type: 'block' },
      condition: {},
    });
    mock.state.contentScripts.push({
      id: 'rvv-sl-old',
      matches: ['*://*.example.com/*'],
      js: ['old.js'],
    });
    await reconcile(settings({ mode: 'selected', sites: [] }));
    expect(fetch).not.toHaveBeenCalled();
    expect(mock.state.contentScripts).toEqual([]);
    expect(mock.state.dynamicRules.map((rule) => rule.id)).toEqual([1]);
    expect(mock.chrome.declarativeNetRequest.getDynamicRules).toHaveBeenCalledWith({
      ruleIds: [1],
    });
    expect(mock.chrome.scripting.getRegisteredContentScripts).toHaveBeenCalledWith({
      ids: [YOUTUBE_SCRIPT_ID],
    });
  });

  it('сбой одного шага не оставляет без сверки остальные; ошибка выходит наружу', async () => {
    await setup([]);
    // Файл шаблонов правил для entity не читается — как повреждённый пакет.
    mock.state.storage[ENTITY_HOSTS_KEY] = [['site.*', 'site.com']];
    servePackageFiles(
      new Map([
        ['entity-rules.json', undefined],
        ['scriptlets/meta.json', { bundles: [], dynamic: [], excludedHosts: [] }],
      ]),
    );
    const failure = reconcile(settings({ allowlist: ['example.com'] }));
    await expect(failure).rejects.toBeInstanceOf(AggregateError);
    await expect(failure).rejects.toMatchObject({
      errors: [
        expect.objectContaining({
          message: expect.stringContaining('entity-rules.json') as string,
        }),
      ],
    });
    // Шаги до и после сбойного выполнены: списки, белый список, скрипт YouTube, значок.
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept());
    expect(mock.state.dynamicRules).toEqual([expect.objectContaining({ id: 1 })]);
    expect(mock.state.contentScripts.some((s) => s.id === YOUTUBE_SCRIPT_ID)).toBe(true);
    expect(mock.state.icon).not.toBeNull();
  });
});

describe('reconcile: rulesets', () => {
  beforeEach(async () => {
    await setup(['easylist']);
  });

  it('включает выбранные списки и выключает остальные', async () => {
    await reconcile(settings({ rulesets: rulesetsWithout('easylist') }));
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('easylist'));
    expect(mock.chrome.declarativeNetRequest.updateEnabledRulesets).toHaveBeenCalledWith({
      enableRulesetIds: DEFAULT_IDS.filter((id) => id !== 'easylist'),
      disableRulesetIds: ['easylist'],
    });
  });

  it('при глобальном выключении отключает все rulesets и счётчик', async () => {
    await reconcile(settings({ enabled: false }));
    expect(mock.state.enabledRulesets).toEqual([]);
    expect(mock.state.actionOptions).toEqual({ displayActionCountAsBadgeText: false });
  });

  it('идемпотентен: без изменений не вызывает updateEnabledRulesets', async () => {
    await reconcile(settings());
    mock.chrome.declarativeNetRequest.updateEnabledRulesets.mockClear();
    await reconcile(settings());
    expect(mock.chrome.declarativeNetRequest.updateEnabledRulesets).not.toHaveBeenCalled();
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept());
  });

  it('включает счётчик на значке, когда защита включена', async () => {
    await reconcile(settings());
    expect(mock.state.actionOptions).toEqual({ displayActionCountAsBadgeText: true });
  });

  it('при другом отказе API не сообщает о нехватке места и повторяет попытку', async () => {
    mock.state.enabledRulesets = allExcept('easyprivacy', 'ublock');
    const error = new Error('Internal error');
    const update = mock.chrome.declarativeNetRequest.updateEnabledRulesets;
    // Сначала отклонён общий вызов, затем включение одного EasyPrivacy.
    update.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    await reconcile(settings());
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('easyprivacy'));
    expect(mock.state.storage[NO_ROOM_KEY]).toEqual(['easyprivacy']);
    expect(warn).toHaveBeenCalledWith(
      expect.not.stringMatching(/лимит|места/i),
      'easyprivacy',
      error,
    );

    await reconcile(settings());
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept());
    expect(mock.state.storage[NO_ROOM_KEY]).toEqual([]);
  });

  it('сверка во время загрузки интерфейса не затирается прежним статусом', async () => {
    mock.state.storage[NO_ROOM_KEY] = ['ublock'];
    const show = vi.fn();
    // get уже прочитал прежнее значение, но onChanged приходит раньше его ответа.
    const loading = watchFailedRulesets(show);
    await chrome.storage.local.set({ [NO_ROOM_KEY]: ['easylist', 'unknown', 'easylist'] });
    await loading;
    expect(show).toHaveBeenCalledExactlyOnceWith(['easylist']);
    await reconcile(settings());
    expect(show).toHaveBeenLastCalledWith([]);
  });
});

describe('reconcile: общий лимит правил Chrome', () => {
  // Места на 10 правил: easylist (4) + easyprivacy (4) + ruadlist (1) + adguardru (1) = 10,
  // а для ublock (3) уже нет — он пропускается, следующие помещаются.
  const counts = Object.fromEntries(FILTER_LIST_IDS.map((id) => [id, 0]));
  Object.assign(counts, { easylist: 4, easyprivacy: 4, ruadlist: 1, adguardru: 1, ublock: 3 });

  beforeEach(async () => {
    mock = await installChromeMock({
      enabledRulesets: ['easylist'],
      staticRules: { counts, limit: 10 },
    });
    ({ reconcile } = await import('../../../src/background/reconcile.ts'));
  });

  it('включает списки по порядку приоритета, не поместившиеся запоминает', async () => {
    await reconcile(settings());
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('ublock'));
    expect(mock.state.storage[NO_ROOM_KEY]).toEqual(['ublock']);
  });

  it('статус снимается, когда место появилось (список выключен в настройках)', async () => {
    await reconcile(settings());
    await reconcile(settings({ rulesets: rulesetsWithout('easyprivacy') }));
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('easyprivacy'));
    expect(mock.state.storage[NO_ROOM_KEY]).toEqual([]);
  });

  it('при глобальном выключении статус пуст', async () => {
    await reconcile(settings());
    await reconcile(settings({ enabled: false }));
    expect(mock.state.enabledRulesets).toEqual([]);
    expect(mock.state.storage[NO_ROOM_KEY]).toEqual([]);
  });

  it('при выключении недоступного списка снимает статус без повторного включения', async () => {
    await reconcile(settings());
    expect(mock.state.storage[NO_ROOM_KEY]).toEqual(['ublock']);
    mock.chrome.declarativeNetRequest.updateEnabledRulesets.mockClear();
    await reconcile(settings({ rulesets: rulesetsWithout('ublock') }));
    expect(mock.chrome.declarativeNetRequest.updateEnabledRulesets).not.toHaveBeenCalled();
    expect(mock.state.storage[NO_ROOM_KEY]).toEqual([]);
  });
});

describe('reconcile: белый список', () => {
  beforeEach(async () => {
    await setup([]);
  });

  it('создаёт правило allowAllRequests с приоритетом выше правил из списков', async () => {
    await reconcile(settings({ allowlist: ['a.com', 'b.com'] }));
    expect(mock.state.dynamicRules).toEqual([
      {
        id: 1,
        priority: 100,
        action: { type: 'allowAllRequests' },
        condition: { requestDomains: ['a.com', 'b.com'], resourceTypes: ['main_frame'] },
      },
    ]);
  });

  it('идемпотентен и удаляет правило, когда список пуст', async () => {
    await reconcile(settings({ allowlist: ['a.com'] }));
    mock.chrome.declarativeNetRequest.updateDynamicRules.mockClear();
    await reconcile(settings({ allowlist: ['a.com'] }));
    expect(mock.chrome.declarativeNetRequest.updateDynamicRules).not.toHaveBeenCalled();
    await reconcile(settings({ allowlist: [] }));
    expect(mock.state.dynamicRules).toEqual([]);
  });
});

describe('reconcile: после обновления расширения', () => {
  it('восстанавливает выключенный список, который манифест снова включил', async () => {
    // После обновления Chrome включает rulesets по манифесту (все enabled: true).
    await setup([...DEFAULT_IDS]);
    await reconcile(settings({ rulesets: rulesetsWithout('easyprivacy') }));
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('easyprivacy'));
  });
});

describe('reconcile: скрипт для рекламы в плеере YouTube', () => {
  beforeEach(async () => {
    await setup([]);
  });

  const registered = () => mock.state.contentScripts.find((s) => s.id === YOUTUBE_SCRIPT_ID);

  it('регистрирует скрипт в мире MAIN на document_start во всех фреймах', async () => {
    await reconcile(settings());
    expect(registered()).toEqual({
      id: YOUTUBE_SCRIPT_ID,
      js: ['youtube.js'],
      matches: ['*://*.youtube-nocookie.com/*', '*://*.youtube.com/*'],
      excludeMatches: [],
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
      persistAcrossSessions: true,
    });
  });

  it('идемпотентен: без изменений не трогает регистрацию', async () => {
    await reconcile(settings());
    await reconcile(settings());
    expect(mock.chrome.scripting.registerContentScripts).toHaveBeenCalledTimes(1);
    expect(mock.chrome.scripting.updateContentScripts).not.toHaveBeenCalled();
    expect(mock.chrome.scripting.unregisterContentScripts).not.toHaveBeenCalled();
  });

  it('порядок шаблонов в ответе Chrome не считается изменением', async () => {
    await reconcile(settings());
    registered()?.matches?.reverse();
    await reconcile(settings());
    expect(mock.chrome.scripting.updateContentScripts).not.toHaveBeenCalled();
  });

  it('восстанавливает регистрацию, которая перестала сохраняться между сессиями', async () => {
    await reconcile(settings());
    const script = registered();
    if (!script) throw new Error('Скрипт YouTube не зарегистрирован');
    script.persistAcrossSessions = false;
    await reconcile(settings());
    expect(registered()?.persistAcrossSessions).toBe(true);
  });

  it.each([
    ['выключена настройка', { youtubeAds: false }],
    ['выключена защита', { enabled: false }],
    [
      'youtube.com и youtube-nocookie.com в белом списке',
      {
        allowlist: ['youtube-nocookie.com', 'youtube.com'],
      },
    ],
  ])('снимает регистрацию: %s', async (_name, patch: Partial<Settings>) => {
    await reconcile(settings());
    await reconcile(settings(patch));
    expect(registered()).toBeUndefined();
    await reconcile(settings(patch));
    expect(mock.chrome.scripting.unregisterContentScripts).toHaveBeenCalledTimes(1);
  });

  it('обновляет исключения, когда в белом списке поддомен YouTube', async () => {
    await reconcile(settings());
    await reconcile(settings({ allowlist: ['example.com', 'music.youtube.com'] }));
    expect(mock.chrome.scripting.updateContentScripts).toHaveBeenCalledTimes(1);
    expect(registered()).toMatchObject({
      matches: ['*://*.youtube-nocookie.com/*', '*://*.youtube.com/*'],
      excludeMatches: ['*://*.music.youtube.com/*'],
    });
  });
});
