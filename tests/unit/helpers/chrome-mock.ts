// Минимальный мок chrome.* для unit-тестов кода service worker.
// Хранит состояние в памяти и позволяет проверять вызовы API.
import { vi } from 'vitest';
import { TEST_PSL_FILE } from './psl.ts';

type Listener = (...args: never[]) => unknown;

function event() {
  const listeners: Listener[] = [];
  return {
    listeners,
    addListener: vi.fn((listener: Listener) => {
      listeners.push(listener);
    }),
  };
}

interface MockState {
  storage: Record<string, unknown>;
  /** chrome.storage.session: данные до перезапуска браузера. */
  session: Record<string, unknown>;
  enabledRulesets: string[];
  dynamicRules: chrome.declarativeNetRequest.Rule[];
  actionOptions: chrome.declarativeNetRequest.ExtensionActionOptions | null;
  /** Значок по умолчанию (последний setIcon без tabId). */
  icon: unknown;
  /** Значки и подсказки отдельных вкладок: tabId → путь к значку 16 px и текст подсказки. */
  tabIcons: Map<number, string>;
  tabTitles: Map<number, string>;
  /** Подсказка по умолчанию (последний setTitle без tabId). */
  title: string | null;
  /** Динамически зарегистрированные content scripts (chrome.scripting.registerContentScripts). */
  contentScripts: chrome.scripting.RegisteredContentScript[];
  /** Открытые вкладки для chrome.tabs.get: id → поля вкладки. */
  tabs: Map<number, Partial<chrome.tabs.Tab>>;
}

interface ChromeMockOptions {
  enabledRulesets?: string[];
  /**
   * Лимит статических правил: число правил каждого ruleset и сколько их можно включить вместе.
   * При превышении updateEnabledRulesets отклоняется без изменений, как в Chrome.
   */
  staticRules?: { readonly counts: Readonly<Record<string, number>>; readonly limit: number };
  storage?: Record<string, unknown>;
}

function createChromeMock(options: ChromeMockOptions = {}) {
  const state: MockState = {
    storage: structuredClone(options.storage ?? {}),
    session: {},
    enabledRulesets: [...(options.enabledRulesets ?? [])],
    dynamicRules: [],
    actionOptions: null,
    icon: null,
    tabIcons: new Map(),
    tabTitles: new Map(),
    title: null,
    contentScripts: [],
    tabs: new Map(),
  };
  const storageChanged = event();
  /** Область chrome.storage поверх объекта: get, set и событие onChanged. */
  const storageArea = (store: Record<string, unknown>, name: string) => ({
    get: vi.fn((keys?: string | string[] | null) => {
      const list =
        keys === undefined || keys === null
          ? Object.keys(store)
          : Array.isArray(keys)
            ? keys
            : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (key in store) result[key] = structuredClone(store[key]);
      }
      return Promise.resolve(result);
    }),
    set: vi.fn((items: Record<string, unknown>) => {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: store[key], newValue: value };
        store[key] = structuredClone(value);
      }
      for (const listener of storageChanged.listeners) {
        (listener as (c: typeof changes, area: string) => void)(changes, name);
      }
      return Promise.resolve();
    }),
    remove: vi.fn((keys: string | string[]) => {
      const changes: Record<string, { oldValue?: unknown }> = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (key in store) {
          changes[key] = { oldValue: store[key] };
          delete store[key];
        }
      }
      if (Object.keys(changes).length > 0) {
        for (const listener of storageChanged.listeners) {
          (listener as (c: typeof changes, area: string) => void)(changes, name);
        }
      }
      return Promise.resolve();
    }),
  });
  const scriptIndex = (id: string): number => state.contentScripts.findIndex((s) => s.id === id);

  const chromeMock = {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) => `chrome-extension://test-extension-id/${path.replace(/^\//, '')}`,
      onInstalled: event(),
      onStartup: event(),
      onMessage: event(),
    },
    // Вместо текста — ключ сообщения: тесты проверяют, какое сообщение выбрано.
    i18n: { getMessage: vi.fn((key: string) => key) },
    storage: {
      onChanged: storageChanged,
      local: storageArea(state.storage, 'local'),
      session: storageArea(state.session, 'session'),
    },
    declarativeNetRequest: {
      getEnabledRulesets: vi.fn(() => Promise.resolve([...state.enabledRulesets])),
      updateEnabledRulesets: vi.fn((update: chrome.declarativeNetRequest.UpdateRulesetOptions) => {
        const disable = new Set(update.disableRulesetIds ?? []);
        const next = state.enabledRulesets.filter((id) => !disable.has(id));
        for (const id of update.enableRulesetIds ?? []) {
          if (!next.includes(id)) next.push(id);
        }
        const limits = options.staticRules;
        if (limits) {
          const used = next.reduce((sum, id) => sum + (limits.counts[id] ?? 0), 0);
          if (used > limits.limit) {
            return Promise.reject(
              new Error('The number of enabled static rules exceeds the limit.'),
            );
          }
        }
        state.enabledRulesets = next;
        return Promise.resolve();
      }),
      getDynamicRules: vi.fn((filter?: chrome.declarativeNetRequest.GetRulesFilter) =>
        Promise.resolve(
          structuredClone(
            state.dynamicRules.filter((r) => !filter?.ruleIds || filter.ruleIds.includes(r.id)),
          ),
        ),
      ),
      updateDynamicRules: vi.fn((update: chrome.declarativeNetRequest.UpdateRuleOptions) => {
        const remove = new Set(update.removeRuleIds ?? []);
        state.dynamicRules = state.dynamicRules.filter((r) => !remove.has(r.id));
        for (const rule of update.addRules ?? []) {
          if (state.dynamicRules.some((r) => r.id === rule.id)) {
            return Promise.reject(new Error(`Rule with id ${rule.id} already exists`));
          }
          state.dynamicRules.push(structuredClone(rule));
        }
        return Promise.resolve();
      }),
      setExtensionActionOptions: vi.fn(
        (opts: chrome.declarativeNetRequest.ExtensionActionOptions) => {
          state.actionOptions = opts;
          return Promise.resolve();
        },
      ),
    },
    scripting: {
      insertCSS: vi.fn((_injection: chrome.scripting.CSSInjection) => Promise.resolve()),
      executeScript: vi.fn((_injection: chrome.scripting.ScriptInjection<unknown[], unknown>) =>
        Promise.resolve([]),
      ),
      // Как в Chrome: повторный id при регистрации и неизвестный id при обновлении/удалении — ошибка.
      getRegisteredContentScripts: vi.fn((filter?: chrome.scripting.ContentScriptFilter) =>
        Promise.resolve(
          structuredClone(
            state.contentScripts.filter((s) => !filter?.ids || filter.ids.includes(s.id)),
          ),
        ),
      ),
      registerContentScripts: vi.fn((scripts: chrome.scripting.RegisteredContentScript[]) => {
        if (scripts.some((s) => scriptIndex(s.id) >= 0)) {
          return Promise.reject(new Error('Duplicate script ID'));
        }
        state.contentScripts.push(...structuredClone(scripts));
        return Promise.resolve();
      }),
      updateContentScripts: vi.fn((scripts: chrome.scripting.RegisteredContentScript[]) => {
        if (scripts.some((s) => scriptIndex(s.id) < 0)) {
          return Promise.reject(new Error('Nonexistent script ID'));
        }
        for (const script of scripts) {
          const index = scriptIndex(script.id);
          state.contentScripts[index] = { ...state.contentScripts[index]!, ...script };
        }
        return Promise.resolve();
      }),
      unregisterContentScripts: vi.fn((filter?: chrome.scripting.ContentScriptFilter) => {
        if (filter?.ids?.some((id) => scriptIndex(id) < 0)) {
          return Promise.reject(new Error('Nonexistent script ID'));
        }
        state.contentScripts = state.contentScripts.filter(
          (s) => filter?.ids && !filter.ids.includes(s.id),
        );
        return Promise.resolve();
      }),
    },
    commands: { onCommand: event() },
    // Как в Chrome: обращение к закрытой вкладке — ошибка.
    tabs: {
      onCreated: event(),
      reload: vi.fn((tabId: number) =>
        state.tabs.has(tabId)
          ? Promise.resolve()
          : Promise.reject(new Error(`No tab with id: ${tabId}.`)),
      ),
      query: vi.fn((_query: chrome.tabs.QueryInfo) =>
        Promise.resolve([...state.tabs].map(([id, tab]) => ({ id, ...tab }) as chrome.tabs.Tab)),
      ),
      get: vi.fn((tabId: number) => {
        const tab = state.tabs.get(tabId);
        return tab
          ? Promise.resolve({ id: tabId, ...tab } as chrome.tabs.Tab)
          : Promise.reject(new Error(`No tab with id: ${tabId}.`));
      }),
      remove: vi.fn((tabId: number) =>
        state.tabs.delete(tabId)
          ? Promise.resolve()
          : Promise.reject(new Error(`No tab with id: ${tabId}.`)),
      ),
    },
    action: {
      setBadgeBackgroundColor: vi.fn(() => Promise.resolve()),
      setBadgeTextColor: vi.fn(() => Promise.resolve()),
      setBadgeText: vi.fn(() => Promise.resolve()),
      // Как в Chrome: значок закрытой вкладки задать нельзя.
      setIcon: vi.fn((details: { tabId?: number; path?: Record<string, string> }) => {
        if (details.tabId === undefined) {
          state.icon = details;
        } else if (state.tabs.has(details.tabId)) {
          state.tabIcons.set(details.tabId, details.path?.['16'] ?? '');
        } else {
          return Promise.reject(new Error(`No tab with id: ${details.tabId}.`));
        }
        return Promise.resolve();
      }),
      setTitle: vi.fn((details: { tabId?: number; title: string }) => {
        if (details.tabId === undefined) {
          state.title = details.title;
        } else if (state.tabs.has(details.tabId)) {
          state.tabTitles.set(details.tabId, details.title);
        } else {
          return Promise.reject(new Error(`No tab with id: ${details.tabId}.`));
        }
        return Promise.resolve();
      }),
    },
  };
  return { chrome: chromeMock, state };
}

export type ChromeMock = ReturnType<typeof createChromeMock>;

const EMPTY_SCRIPTLETS_META = { bundles: [], dynamic: [], excludedHosts: [] };
const EMPTY_ENTITY_RULES = { blockCount: 0, templates: [] };

/**
 * Раздаёт через fetch файлы «пакета» по путям вида chrome-extension://test-extension-id/<path>.
 * Файл шаблонов правил для entity (пустой) и список публичных суффиксов (тестовый) есть всегда,
 * если тест не задал свои: без них не работают reconcile и всё, что сверяет «site.*».
 */
export function servePackageFiles(files: ReadonlyMap<string, unknown>): void {
  const all = new Map<string, unknown>([
    ['entity-rules.json', EMPTY_ENTITY_RULES],
    ['psl.json', TEST_PSL_FILE],
    ...files,
  ]);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const path = url.replace('chrome-extension://test-extension-id/', '');
      const body = all.get(path);
      return Promise.resolve(
        body === undefined
          ? new Response('', { status: 404 })
          : new Response(JSON.stringify(body), { status: 200 }),
      );
    }),
  );
}

/** Подменяет глобальный chrome и сбрасывает кэш модулей, чтобы они подхватили мок. */
export async function installChromeMock(options: ChromeMockOptions = {}): Promise<ChromeMock> {
  const mock = createChromeMock(options);
  vi.stubGlobal('chrome', mock.chrome);
  servePackageFiles(new Map([['scriptlets/meta.json', EMPTY_SCRIPTLETS_META]]));
  vi.resetModules();
  return Promise.resolve(mock);
}
