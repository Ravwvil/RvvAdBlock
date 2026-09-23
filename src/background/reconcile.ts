// Приведение состояния declarativeNetRequest и значка в соответствие с настройками.
// Идемпотентно: можно вызывать сколько угодно раз, лишних вызовов API не делается.
// Вызывается при установке/обновлении (набор включённых rulesets не переживает обновление
// расширения), при старте браузера и после каждого изменения настроек.
import { FILTER_LIST_IDS } from '../shared/filter-lists.ts';
import type { Settings } from '../shared/settings.ts';

const BADGE_BACKGROUND = '#b71c1c';
const BADGE_TEXT = '#ffffff';

export function desiredRulesets(settings: Settings): string[] {
  return settings.enabled ? FILTER_LIST_IDS.filter((id) => settings.rulesets[id]) : [];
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

async function reconcileAction(settings: Settings): Promise<void> {
  // Счётчик заблокированного на значке — средствами Chrome, без declarativeNetRequestFeedback.
  await chrome.declarativeNetRequest.setExtensionActionOptions({
    displayActionCountAsBadgeText: settings.enabled,
  });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_BACKGROUND });
  await chrome.action.setBadgeTextColor({ color: BADGE_TEXT });
}

export async function reconcile(settings: Settings): Promise<void> {
  await reconcileRulesets(settings);
  await reconcileAction(settings);
}
