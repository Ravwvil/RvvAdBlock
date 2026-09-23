import { beforeEach, describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/settings.ts';
import { installChromeMock, type ChromeMock } from '../helpers/chrome-mock.ts';

let mock: ChromeMock;
let reconcile: (settings: Settings) => Promise<void>;

async function setup(enabledRulesets: string[]): Promise<void> {
  mock = await installChromeMock({ enabledRulesets });
  ({ reconcile } = await import('../../../src/background/reconcile.ts'));
}

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...defaultSettings(), ...patch });

describe('reconcile: rulesets', () => {
  beforeEach(async () => {
    await setup(['easylist']);
  });

  it('включает выбранные списки и выключает остальные', async () => {
    await reconcile(settings({ rulesets: { easylist: false, easyprivacy: true, ruadlist: true } }));
    expect(mock.state.enabledRulesets.sort()).toEqual(['easyprivacy', 'ruadlist']);
    expect(mock.chrome.declarativeNetRequest.updateEnabledRulesets).toHaveBeenCalledWith({
      enableRulesetIds: ['easyprivacy', 'ruadlist'],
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
    expect(mock.state.enabledRulesets.sort()).toEqual(['easylist', 'easyprivacy', 'ruadlist']);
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
    await setup(['easylist', 'easyprivacy', 'ruadlist']);
    await reconcile(settings({ rulesets: { easylist: true, easyprivacy: false, ruadlist: true } }));
    expect(mock.state.enabledRulesets.sort()).toEqual(['easylist', 'ruadlist']);
  });
});
