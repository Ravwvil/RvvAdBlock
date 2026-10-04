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
    removeListener: vi.fn(),
  };
}

export interface MockState {
  storage: Record<string, unknown>;
  enabledRulesets: string[];
  dynamicRules: chrome.declarativeNetRequest.Rule[];
  actionOptions: chrome.declarativeNetRequest.ExtensionActionOptions | null;
  icon: unknown;
  /** Динамически зарегистрированные content scripts (chrome.scripting.registerContentScripts). */
  contentScripts: chrome.scripting.RegisteredContentScript[];
  /** Открытые вкладки для chrome.tabs.get: id → поля вкладки. */
  tabs: Map<number, Partial<chrome.tabs.Tab>>;
}

export interface ChromeMockOptions {
  enabledRulesets?: string[];
  /**
   * Лимит статических правил: число правил каждого ruleset и сколько их можно включить вместе.
   * При превышении updateEnabledRulesets отклоняется без изменений, как в Chrome.
   */
  staticRules?: { readonly counts: Readonly<Record<string, number>>; readonly limit: number };
  storage?: Record<string, unknown>;
}

export function createChromeMock(options: ChromeMockOptions = {}) {
  const state: MockState = {
    storage: structuredClone(options.storage ?? {}),
    enabledRulesets: [...(options.enabledRulesets ?? [])],
    dynamicRules: [],
    actionOptions: null,
    icon: null,
    contentScripts: [],
    tabs: new Map(),
  };
  const storageChanged = event();
  const scriptIndex = (id: string): number => state.contentScripts.findIndex((s) => s.id === id);

  const chromeMock = {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) => `chrome-extension://test-extension-id/${path.replace(/^\//, '')}`,
      onInstalled: event(),
      onStartup: event(),
      onMessage: event(),
    },
    storage: {
      onChanged: storageChanged,
      local: {
        get: vi.fn((keys?: string | string[] | null) => {
          const list =
            keys === undefined || keys === null
              ? Object.keys(state.storage)
              : Array.isArray(keys)
                ? keys
                : [keys];
          const result: Record<string, unknown> = {};
          for (const key of list) {
            if (key in state.storage) result[key] = structuredClone(state.storage[key]);
          }
          return Promise.resolve(result);
        }),
        set: vi.fn((items: Record<string, unknown>) => {
          const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
          for (const [key, value] of Object.entries(items)) {
            changes[key] = { oldValue: state.storage[key], newValue: value };
            state.storage[key] = structuredClone(value);
          }
          for (const listener of storageChanged.listeners) {
            (listener as (c: typeof changes, area: string) => void)(changes, 'local');
          }
          return Promise.resolve();
        }),
      },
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
      getDynamicRules: vi.fn(() => Promise.resolve(structuredClone(state.dynamicRules))),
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
    // Как в Chrome: обращение к закрытой вкладке — ошибка.
    tabs: {
      onCreated: event(),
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
      setIcon: vi.fn((details: unknown) => {
        state.icon = details;
        return Promise.resolve();
      }),
    },
  };
  return { chrome: chromeMock, state };
}

export type ChromeMock = ReturnType<typeof createChromeMock>;

export const EMPTY_SCRIPTLETS_META = { bundles: [], dynamic: [], excludedHosts: [] };
export const EMPTY_ENTITY_RULES = { blockCount: 0, templates: [] };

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
