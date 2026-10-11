import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ActionState } from '../../../src/background/action.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../../src/shared/settings.ts';
import type { SiteScope } from '../../../src/shared/site-scope.ts';
import { installChromeMock, type ChromeMock } from '../helpers/chrome-mock.ts';

type Sender = chrome.runtime.MessageSender;

let mock: ChromeMock;
let actionState: (scope: SiteScope, host: string | null) => ActionState;
let defaultActionState: (scope: Pick<SiteScope, 'enabled' | 'mode'>) => ActionState;
let reconcileAction: (settings: Settings) => Promise<void>;
let refreshTabAction: (sender: Sender) => Promise<void>;

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...defaultSettings(), ...patch });

/** Настройки — через хранилище: так сбрасывается кэш настроек в service worker. */
const store = (patch: Partial<Settings>): Promise<void> =>
  mock.chrome.storage.local.set({ [SETTINGS_KEY]: settings(patch) });

const openTab = (id: number, url?: string): void => {
  mock.state.tabs.set(id, url === undefined ? {} : { url });
};

const mainFrame = (tabId: number, url: string): Sender => ({
  id: 'test-extension-id',
  documentId: 'doc-1',
  frameId: 0,
  url,
  tab: { id: tabId, url } as chrome.tabs.Tab,
});

const ON = '/icons/icon-16.png';
const IDLE = '/icons/icon-idle-16.png';
const OFF = '/icons/icon-off-16.png';
const defaultIcon = (): string | undefined =>
  (mock.state.icon as { path?: Record<string, string> } | null)?.path?.['16'];

beforeEach(async () => {
  mock = await installChromeMock();
  ({ actionState, defaultActionState, reconcileAction, refreshTabAction } =
    await import('../../../src/background/action.ts'));
});

describe('вид значка', () => {
  const selected = settings({ sites: ['site.com'] });
  const all = settings({ mode: 'all', allowlist: ['allowed.com'] });

  it.each<[string, Settings, string | null, ActionState]>([
    ['включённый сайт', selected, 'www.site.com', 'on'],
    ['невключённый сайт', selected, 'other.com', 'idle'],
    ['не http(s) в режиме «selected»', selected, null, 'idle'],
    ['режим «all»', all, 'other.com', 'on'],
    ['сайт из белого списка', all, 'sub.allowed.com', 'idle'],
    ['не http(s) в режиме «all»', all, null, 'on'],
    ['расширение выключено', { ...selected, enabled: false }, 'site.com', 'off'],
  ])('%s', (_name, scope, host, expected) => {
    expect(actionState(scope, host)).toBe(expected);
  });

  it('вид по умолчанию совпадает с видом вкладки без адреса', () => {
    for (const scope of [selected, all, { ...all, enabled: false }]) {
      expect(defaultActionState(scope)).toBe(actionState(scope, null));
    }
  });
});

describe('reconcileAction', () => {
  it('файлы значков всех трёх видов и размеров есть в src/icons', async () => {
    const paths = new Set<string>();
    for (const patch of [{ mode: 'all' }, { mode: 'selected' }, { enabled: false }] as const) {
      await reconcileAction(settings(patch));
      const icon = mock.state.icon as { path: Record<string, string> };
      Object.values(icon.path).forEach((path) => paths.add(path));
    }
    expect([...paths].sort()).toEqual(
      ['icon', 'icon-idle', 'icon-off'].flatMap((name) => [
        `/icons/${name}-16.png`,
        `/icons/${name}-32.png`,
      ]),
    );
    const src = join(import.meta.dirname, '..', '..', '..', 'src');
    for (const path of paths) expect(existsSync(join(src, path)), path).toBe(true);
  });

  it('режим «selected»: по умолчанию — контур, у вкладки включённого сайта — красный', async () => {
    openTab(1, 'https://www.site.com/page');
    openTab(2, 'https://other.com/');
    openTab(3, 'chrome://extensions/');
    openTab(4); // адрес недоступен
    await reconcileAction(settings({ sites: ['site.com'] }));
    expect(defaultIcon()).toBe(IDLE);
    expect(mock.state.title).toBe('actionTitleIdle');
    expect(Object.fromEntries(mock.state.tabIcons)).toEqual({ 1: ON, 2: IDLE, 3: IDLE, 4: IDLE });
    expect(Object.fromEntries(mock.state.tabTitles)).toEqual({
      1: 'actionTitleOn',
      2: 'actionTitleIdle',
      3: 'actionTitleIdle',
      4: 'actionTitleIdle',
    });
  });

  it('режим «all»: по умолчанию — красный, у вкладки сайта из белого списка — контур', async () => {
    openTab(1, 'https://allowed.com/');
    openTab(2, 'https://other.com/');
    await reconcileAction(settings({ mode: 'all', allowlist: ['allowed.com'] }));
    expect(defaultIcon()).toBe(ON);
    expect(mock.state.title).toBe('actionTitleOn');
    expect(Object.fromEntries(mock.state.tabIcons)).toEqual({ 1: IDLE, 2: ON });
  });

  it('смена настроек меняет вид уже открытых вкладок', async () => {
    openTab(1, 'https://site.com/');
    await reconcileAction(settings({ sites: ['site.com'] }));
    expect(mock.state.tabIcons.get(1)).toBe(ON);
    await reconcileAction(settings({ sites: [] }));
    expect(mock.state.tabIcons.get(1)).toBe(IDLE);
    await reconcileAction(settings({ sites: ['site.com'], enabled: false }));
    expect(defaultIcon()).toBe(OFF);
    expect(mock.state.tabIcons.get(1)).toBe(OFF);
    expect(mock.state.tabTitles.get(1)).toBe('actionTitleOff');
  });

  it('вкладка, закрытая во время сверки, не мешает остальным', async () => {
    openTab(1, 'https://site.com/');
    openTab(2, 'https://site.com/');
    mock.chrome.tabs.query.mockImplementationOnce(() => {
      const tabs = [...mock.state.tabs].map(([id, tab]) => ({ id, ...tab }) as chrome.tabs.Tab);
      mock.state.tabs.delete(1);
      return Promise.resolve(tabs);
    });
    await expect(reconcileAction(settings({ sites: ['site.com'] }))).resolves.toBeUndefined();
    expect(Object.fromEntries(mock.state.tabIcons)).toEqual({ 2: ON });
  });
});

describe('refreshTabAction', () => {
  it('главный фрейм включённого сайта: значок вкладки — красный', async () => {
    openTab(5, 'https://site.com/');
    await store({ sites: ['site.com'] });
    await refreshTabAction(mainFrame(5, 'https://site.com/'));
    expect(mock.state.tabIcons.get(5)).toBe(ON);
    expect(mock.state.tabTitles.get(5)).toBe('actionTitleOn');
    // Значок по умолчанию сообщение не трогает.
    expect(mock.state.icon).toBeNull();
  });

  it('сайт из белого списка в режиме «all»: значок вкладки — контур', async () => {
    openTab(5, 'https://allowed.com/');
    await store({ mode: 'all', allowlist: ['allowed.com'] });
    await refreshTabAction(mainFrame(5, 'https://allowed.com/'));
    expect(mock.state.tabIcons.get(5)).toBe(IDLE);
  });

  it('решает адрес отправителя, а не вкладки', async () => {
    // Вкладка ещё показывает прежний адрес, а главный фрейм уже у новой страницы.
    openTab(5, 'https://other.com/');
    await store({ sites: ['site.com'] });
    await refreshTabAction({
      ...mainFrame(5, 'https://site.com/'),
      tab: { id: 5, url: 'https://other.com/' } as chrome.tabs.Tab,
    });
    expect(mock.state.tabIcons.get(5)).toBe(ON);
  });

  const page = mainFrame(5, 'https://site.com/');
  const { tab: _tab, ...withoutTab } = page;
  it.each<[string, Sender]>([
    ['фрейм', { ...page, frameId: 3 }],
    ['страница, загруженная заранее', { ...page, frameId: 12, documentLifecycle: 'prerender' }],
    ['отправитель без вкладки', withoutTab],
  ])('%s — значок не меняется', async (_name, sender) => {
    openTab(5, 'https://other.com/');
    await store({ sites: ['site.com'] });
    await refreshTabAction(sender);
    expect(mock.state.tabIcons.size).toBe(0);
    expect(mock.chrome.action.setIcon).not.toHaveBeenCalled();
  });
});
