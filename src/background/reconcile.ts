// Приведение состояния declarativeNetRequest, скрипта YouTube, скриптлетов и значка в соответствие
// с настройками.
// Идемпотентно: можно вызывать сколько угодно раз, лишних вызовов API не делается.
// Вызывается при установке/обновлении (набор включённых rulesets не переживает обновление
// расширения), при старте браузера и после каждого изменения настроек.
import { FILTER_LIST_IDS } from '../shared/filter-lists.ts';
import type { Settings } from '../shared/settings.ts';
import { YOUTUBE_SCRIPT_ID, youtubeScript } from '../shared/youtube.ts';
import { reconcileScriptlets } from './scriptlets.ts';

const BADGE_BACKGROUND = '#b71c1c';
const BADGE_TEXT = '#ffffff';

/** Белый список — одно динамическое правило allowAllRequests. */
export const ALLOWLIST_RULE_ID = 1;
/** Выше любого правила из списков (там максимум 3), поэтому белый список побеждает всегда. */
export const ALLOWLIST_PRIORITY = 100;

const ICON_SIZES = [16, 32] as const;
const iconPaths = (name: 'icon' | 'icon-off'): Record<string, string> =>
  Object.fromEntries(ICON_SIZES.map((size) => [String(size), `/icons/${name}-${size}.png`]));

export function desiredRulesets(settings: Settings): string[] {
  return settings.enabled ? FILTER_LIST_IDS.filter((id) => settings.rulesets[id]) : [];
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

async function reconcileRulesets(settings: Settings): Promise<void> {
  const desired = desiredRulesets(settings);
  const current = await chrome.declarativeNetRequest.getEnabledRulesets();
  const enableRulesetIds = desired.filter((id) => !current.includes(id));
  const disableRulesetIds = current.filter((id) => !desired.includes(id));
  if (enableRulesetIds.length > 0 || disableRulesetIds.length > 0) {
    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds,
      disableRulesetIds,
    });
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
    list(a.condition.resourceTypes) === list(b.condition.resourceTypes)
  );
}

async function reconcileAllowlist(settings: Settings): Promise<void> {
  const desired = allowlistRule(settings.allowlist);
  const current = await chrome.declarativeNetRequest.getDynamicRules();
  const [only] = current;
  const upToDate =
    desired === null
      ? current.length === 0
      : current.length === 1 && !!only && sameRule(only, desired);
  if (upToDate) return;
  // Удаление и добавление в одном вызове — атомарно.
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: current.map((rule) => rule.id),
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

export async function reconcile(settings: Settings): Promise<void> {
  await reconcileRulesets(settings);
  await reconcileAllowlist(settings);
  await reconcileYoutube(settings);
  await reconcileScriptlets(settings);
  await reconcileAction(settings);
}
