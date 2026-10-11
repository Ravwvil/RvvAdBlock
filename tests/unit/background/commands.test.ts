import { beforeEach, describe, expect, it } from 'vitest';
import type { SerialQueue } from '../../../src/background/queue.ts';
import type { UiRequest } from '../../../src/shared/messages.ts';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../../../src/shared/settings.ts';
import { installChromeMock, type ChromeMock } from '../helpers/chrome-mock.ts';

let mock: ChromeMock;
let queue: SerialQueue;
let toggleSiteRequest: (settings: Settings, host: string) => UiRequest | null;
let handleCommand: (
  command: string,
  tab: chrome.tabs.Tab | undefined,
  queue: SerialQueue,
) => Promise<void>;

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...defaultSettings(), ...patch });
const stored = (): Settings => mock.state.storage[SETTINGS_KEY] as Settings;

/** Открытая вкладка с адресом url (как её получает обработчик сочетания клавиш). */
function tab(id: number, url?: string): chrome.tabs.Tab {
  mock.state.tabs.set(id, url === undefined ? {} : { url });
  return { id, ...(url === undefined ? {} : { url }) } as chrome.tabs.Tab;
}

async function setup(patch: Partial<Settings> = {}): Promise<void> {
  mock = await installChromeMock();
  mock.state.storage[SETTINGS_KEY] = settings(patch);
  ({ toggleSiteRequest, handleCommand } = await import('../../../src/background/commands.ts'));
  queue = (await import('../../../src/background/queue.ts')).createSerialQueue();
}

const press = (target: chrome.tabs.Tab | undefined, command = 'toggle-site'): Promise<void> =>
  handleCommand(command, target, queue);

describe('toggleSiteRequest', () => {
  beforeEach(() => setup());

  it.each<[string, Partial<Settings>, UiRequest | null]>([
    ['«selected», сайт не включён', {}, { type: 'enableSite', host: 'site.com' }],
    [
      '«selected», сайт включён',
      { sites: ['site.com'] },
      { type: 'disableSite', host: 'site.com' },
    ],
    ['«all», защита работает', { mode: 'all' }, { type: 'allowSite', host: 'site.com' }],
    [
      '«all», сайт в белом списке',
      { mode: 'all', allowlist: ['site.com'] },
      { type: 'disallowSite', host: 'site.com' },
    ],
    ['расширение выключено', { enabled: false }, null],
  ])('%s', (_name, patch, expected) => {
    expect(toggleSiteRequest(settings(patch), 'site.com')).toEqual(expected);
  });
});

describe('сочетание клавиш «защита на этом сайте»', () => {
  it('режим «selected»: включает сайт, применяет правило и перезагружает вкладку', async () => {
    await setup();
    await press(tab(7, 'https://www.site.com/page?x=1'));
    expect(stored().sites).toEqual(['site.com']);
    expect(mock.state.dynamicRules).toEqual([
      expect.objectContaining({
        condition: expect.objectContaining({ excludedRequestDomains: ['site.com'] }) as unknown,
      }),
    ]);
    expect(mock.chrome.tabs.reload).toHaveBeenCalledExactlyOnceWith(7);
    // Значок вкладки меняется сразу, ещё до перезагрузки.
    expect(mock.state.tabIcons.get(7)).toBe('/icons/icon-16.png');
  });

  it('повторное нажатие выключает сайт; запись родительского домена снимается целиком', async () => {
    await setup({ sites: ['example.com'] });
    await press(tab(7, 'https://shop.example.com/'));
    expect(stored().sites).toEqual([]);
    expect(mock.chrome.tabs.reload).toHaveBeenCalledExactlyOnceWith(7);
  });

  it('режим «all»: добавляет сайт в белый список и убирает его оттуда', async () => {
    await setup({ mode: 'all' });
    const page = tab(7, 'https://site.com/');
    await press(page);
    expect(stored().allowlist).toEqual(['site.com']);
    await press(page);
    expect(stored().allowlist).toEqual([]);
    expect(mock.chrome.tabs.reload).toHaveBeenCalledTimes(2);
  });

  it('два быстрых нажатия выполняются по очереди: включить, затем выключить', async () => {
    await setup();
    const page = tab(7, 'https://site.com/');
    await Promise.all([press(page), press(page)]);
    expect(stored().sites).toEqual([]);
    expect(mock.chrome.tabs.reload).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => chrome.tabs.Tab | undefined]>([
    ['служебная страница', () => tab(7, 'chrome://extensions/')],
    ['адрес вкладки недоступен', () => tab(7)],
    ['вкладка неизвестна', () => undefined],
  ])('%s — ничего не происходит', async (_name, target) => {
    await setup();
    await press(target());
    expect(mock.chrome.storage.local.set).not.toHaveBeenCalled();
    expect(mock.chrome.tabs.reload).not.toHaveBeenCalled();
  });

  it('расширение выключено — список сайтов не меняется, вкладка не перезагружается', async () => {
    await setup({ enabled: false });
    await press(tab(7, 'https://site.com/'));
    expect(stored().sites).toEqual([]);
    expect(mock.chrome.tabs.reload).not.toHaveBeenCalled();
  });

  it('другая команда не обрабатывается', async () => {
    await setup();
    await press(tab(7, 'https://site.com/'), 'something-else');
    expect(stored().sites).toEqual([]);
    expect(mock.chrome.tabs.reload).not.toHaveBeenCalled();
  });

  it('список сайтов заполнен — ошибка, вкладка не перезагружается', async () => {
    const sites = Array.from({ length: 5000 }, (_, i) => `site${i}.com`).sort();
    await setup({ sites });
    await expect(press(tab(7, 'https://new-site.com/'))).rejects.toThrow('errorAllowlistFull');
    expect(stored().sites).toHaveLength(5000);
    expect(mock.chrome.tabs.reload).not.toHaveBeenCalled();
  });
});
