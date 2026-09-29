import { beforeEach, describe, expect, it } from 'vitest';
import { FILTER_LIST_IDS, type FilterListId } from '../../../src/shared/filter-lists.ts';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import { YOUTUBE_SCRIPT_ID } from '../../../src/shared/youtube.ts';
import { installChromeMock, type ChromeMock } from '../helpers/chrome-mock.ts';

let mock: ChromeMock;
let reconcile: (settings: Settings) => Promise<void>;

async function setup(enabledRulesets: string[]): Promise<void> {
  mock = await installChromeMock({ enabledRulesets });
  ({ reconcile } = await import('../../../src/background/reconcile.ts'));
}

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...defaultSettings(), ...patch });

/** Все списки включены, кроме перечисленных. */
const rulesetsWithout = (...off: FilterListId[]): Settings['rulesets'] =>
  Object.fromEntries(FILTER_LIST_IDS.map((id) => [id, !off.includes(id)])) as Record<
    FilterListId,
    boolean
  >;
const allExcept = (...off: FilterListId[]): string[] =>
  FILTER_LIST_IDS.filter((id) => !off.includes(id)).sort();

describe('reconcile: rulesets', () => {
  beforeEach(async () => {
    await setup(['easylist']);
  });

  it('включает выбранные списки и выключает остальные', async () => {
    await reconcile(settings({ rulesets: rulesetsWithout('easylist') }));
    expect(mock.state.enabledRulesets.sort()).toEqual(allExcept('easylist'));
    expect(mock.chrome.declarativeNetRequest.updateEnabledRulesets).toHaveBeenCalledWith({
      enableRulesetIds: FILTER_LIST_IDS.filter((id) => id !== 'easylist'),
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
    await setup([...FILTER_LIST_IDS]);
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
