// Приведение состояния declarativeNetRequest (rulesets, правило области действия, правила для
// entity), скрипта YouTube, скриптлетов и значка в соответствие с настройками.
// Идемпотентно: можно вызывать сколько угодно раз, лишних вызовов API не делается.
// Вызывается при установке/обновлении (набор включённых rulesets не переживает обновление
// расширения), при старте браузера и после каждого изменения настроек.
import { NO_ROOM_KEY, normalizeNoRoom } from '../shared/rulesets-status.ts';
import { enabledLists, type Settings } from '../shared/settings.ts';
import { YOUTUBE_SCRIPT_ID, youtubeScript } from '../shared/youtube.ts';
import { reconcileEntityRules } from './entity-rules.ts';
import { reconcileScriptlets } from './scriptlets.ts';

const BADGE_BACKGROUND = '#b71c1c';
const BADGE_TEXT = '#ffffff';

/** Где защита не работает — одно динамическое правило allowAllRequests (см. scopeRule). */
export const ALLOWLIST_RULE_ID = 1;
/** Выше любого правила из списков (там максимум 4), поэтому это правило побеждает всегда. */
export const ALLOWLIST_PRIORITY = 100;

const ICON_SIZES = [16, 32] as const;
const iconPaths = (name: 'icon' | 'icon-off'): Record<string, string> =>
  Object.fromEntries(ICON_SIZES.map((size) => [String(size), `/icons/${name}-${size}.png`]));

export function desiredRulesets(settings: Settings): string[] {
  return settings.enabled ? enabledLists(settings) : [];
}

/**
 * allowAllRequests для main_frame: разрешает саму страницу сайта из белого списка и все запросы
 * внутри неё, включая фреймы. requestDomains покрывает и поддомены.
 */
export function allowlistRule(
  allowlist: readonly string[],
): chrome.declarativeNetRequest.Rule | null {
  if (allowlist.length === 0) return null;
  return {
    id: ALLOWLIST_RULE_ID,
    priority: ALLOWLIST_PRIORITY,
    action: { type: 'allowAllRequests' },
    condition: {
      requestDomains: [...allowlist],
      resourceTypes: ['main_frame'],
    },
  };
}

/**
 * Правило области действия защиты. В режиме «all» — белый список. В режиме «selected» наоборот:
 * allowAllRequests для любой вкладки, кроме включённых сайтов, поэтому на остальных сайтах правила
 * списков не действуют. Действует на вкладки: запросы из service worker сайта к вкладке не
 * привязаны и по-прежнему проходят через правила списков.
 */
export function scopeRule(
  settings: Pick<Settings, 'mode' | 'sites' | 'allowlist'>,
): chrome.declarativeNetRequest.Rule | null {
  if (settings.mode === 'all') return allowlistRule(settings.allowlist);
  return {
    id: ALLOWLIST_RULE_ID,
    priority: ALLOWLIST_PRIORITY,
    action: { type: 'allowAllRequests' },
    condition: {
      ...(settings.sites.length > 0 ? { excludedRequestDomains: [...settings.sites] } : {}),
      resourceTypes: ['main_frame'],
    },
  };
}

/**
 * Гарантированный минимум (30 000 правил) достаётся спискам, включённым в манифесте; остальные
 * берут место из общего лимита Chrome, который делят все расширения. Если места не хватает,
 * updateEnabledRulesets отклоняется целиком — тогда списки включаются по одному в порядке
 * приоритета (FILTER_LIST_IDS), а не поместившиеся запоминаются для страницы настроек.
 */
async function reconcileRulesets(settings: Settings): Promise<void> {
  const desired = desiredRulesets(settings);
  const current = await chrome.declarativeNetRequest.getEnabledRulesets();
  const enableRulesetIds = desired.filter((id) => !current.includes(id));
  const disableRulesetIds = current.filter((id) => !desired.includes(id));
  const noRoom: string[] = [];
  if (enableRulesetIds.length > 0 || disableRulesetIds.length > 0) {
    try {
      await chrome.declarativeNetRequest.updateEnabledRulesets({
        enableRulesetIds,
        disableRulesetIds,
      });
    } catch {
      // Выключение освобождает место — сначала оно.
      if (disableRulesetIds.length > 0) {
        await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds });
      }
      for (const id of enableRulesetIds) {
        try {
          await chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: [id] });
        } catch (error) {
          console.warn('Список не включён: нет места в общем лимите правил Chrome', id, error);
          noRoom.push(id);
        }
      }
    }
  }
  await saveNoRoom(noRoom);
}

/**
 * Запоминает списки, которым не хватило места. Каждый нужный, но не включённый список пробуется
 * заново при каждой сверке, поэтому прошлый статус не нужен. Пишет, только если он изменился.
 */
async function saveNoRoom(failed: readonly string[]): Promise<void> {
  const stored = await chrome.storage.local.get(NO_ROOM_KEY);
  const before = normalizeNoRoom(stored[NO_ROOM_KEY]);
  const next = normalizeNoRoom(failed);
  if (JSON.stringify(next) !== JSON.stringify(before)) {
    await chrome.storage.local.set({ [NO_ROOM_KEY]: next });
  }
}

/** Сравнение по смыслу: Chrome может вернуть правило с другим порядком полей. */
function sameRule(
  a: chrome.declarativeNetRequest.Rule,
  b: chrome.declarativeNetRequest.Rule,
): boolean {
  const list = (value: readonly string[] | undefined): string => JSON.stringify(value ?? []);
  return (
    a.id === b.id &&
    a.priority === b.priority &&
    a.action.type === b.action.type &&
    list(a.condition.requestDomains) === list(b.condition.requestDomains) &&
    list(a.condition.excludedRequestDomains) === list(b.condition.excludedRequestDomains) &&
    list(a.condition.resourceTypes) === list(b.condition.resourceTypes)
  );
}

/** Управляет только своим правилом (id 1): остальные динамические правила — для entity. */
async function reconcileScope(settings: Settings): Promise<void> {
  const desired = scopeRule(settings);
  const current = (await chrome.declarativeNetRequest.getDynamicRules()).find(
    (rule) => rule.id === ALLOWLIST_RULE_ID,
  );
  const upToDate = desired === null ? !current : !!current && sameRule(current, desired);
  if (upToDate) return;
  // Удаление и добавление в одном вызове — атомарно.
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: current ? [ALLOWLIST_RULE_ID] : [],
    addRules: desired ? [desired] : [],
  });
}

async function reconcileAction(settings: Settings): Promise<void> {
  // Счётчик заблокированного на значке — средствами Chrome, без declarativeNetRequestFeedback.
  await chrome.declarativeNetRequest.setExtensionActionOptions({
    displayActionCountAsBadgeText: settings.enabled,
  });
  if (!settings.enabled) await chrome.action.setBadgeText({ text: '' });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_BACKGROUND });
  await chrome.action.setBadgeTextColor({ color: BADGE_TEXT });
  await chrome.action.setIcon({ path: iconPaths(settings.enabled ? 'icon' : 'icon-off') });
}

function sameScript(
  a: chrome.scripting.RegisteredContentScript,
  b: chrome.scripting.RegisteredContentScript,
): boolean {
  // Порядок шаблонов не важен: Chrome возвращает их отсортированными.
  const set = (value: readonly string[] | undefined): string =>
    JSON.stringify([...(value ?? [])].sort());
  const list = (value: readonly string[] | undefined): string => JSON.stringify(value ?? []);
  return (
    list(a.js) === list(b.js) &&
    set(a.matches) === set(b.matches) &&
    set(a.excludeMatches) === set(b.excludeMatches) &&
    a.runAt === b.runAt &&
    !!a.allFrames === !!b.allFrames &&
    (a.world ?? 'ISOLATED') === (b.world ?? 'ISOLATED')
  );
}

/** Скрипт для рекламы в плеере YouTube: зарегистрирован, только когда он нужен. */
async function reconcileYoutube(settings: Settings): Promise<void> {
  const desired = youtubeScript(settings);
  const [current] = await chrome.scripting.getRegisteredContentScripts({
    ids: [YOUTUBE_SCRIPT_ID],
  });
  if (!desired) {
    if (current) await chrome.scripting.unregisterContentScripts({ ids: [YOUTUBE_SCRIPT_ID] });
  } else if (!current) {
    await chrome.scripting.registerContentScripts([desired]);
  } else if (!sameScript(current, desired)) {
    await chrome.scripting.updateContentScripts([desired]);
  }
}

/**
 * Шаги независимы: сбой одного (например, не прочитался файл из пакета) не должен оставить без
 * сверки остальные. Ошибки собираются и выходят наружу одной, когда все шаги выполнены.
 */
export async function reconcile(settings: Settings): Promise<void> {
  const steps = [
    reconcileRulesets,
    reconcileScope,
    reconcileEntityRules,
    reconcileYoutube,
    reconcileScriptlets,
    reconcileAction,
  ];
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step(settings);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, 'Не удалось применить настройки');
}
