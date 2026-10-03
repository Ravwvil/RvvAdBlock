// Число заблокированных запросов на текущей странице вкладки (для popup).
//
// Без declarativeNetRequestFeedback текст значка прочитать нельзя (getBadgeText вернёт заглушку),
// поэтому используется getMatchedRules. Он доступен благодаря activeTab, который Chrome выдаёт при
// открытии popup. Чтобы не считать блокировки предыдущей страницы вкладки, берётся только то, что
// сработало после начала загрузки текущего документа (performance.timeOrigin).
import { DYNAMIC_RULESET_ID } from '../shared/entity-rules.ts';
import type { FiltersMeta } from '../shared/filters-meta.ts';

export function countBlocked(
  matched: readonly chrome.declarativeNetRequest.MatchedRuleInfo[],
  meta: FiltersMeta,
): number {
  const blockMaxId = new Map<string, number>(meta.lists.map((l) => [l.id, l.blockMaxId]));
  const entity = meta.entityRules;
  return matched.filter(({ rule }) => {
    // Динамические правила: блокирующие — только правила для entity-доменов из этого диапазона
    // id; правило области действия защиты (id 1) — исключение.
    if (rule.rulesetId === DYNAMIC_RULESET_ID) {
      return rule.ruleId >= entity.firstId && rule.ruleId <= entity.blockMaxId;
    }
    const max = blockMaxId.get(rule.rulesetId);
    // Правила с id ≤ blockMaxId — блокирующие; остальные — исключения и модификаторы.
    return max !== undefined && rule.ruleId <= max;
  }).length;
}

/** null — узнать не удалось (служебная страница, нет доступа, исчерпана квота). */
export async function blockedOnPage(tabId: number, meta: FiltersMeta): Promise<number | null> {
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => performance.timeOrigin,
    });
    const timeOrigin = typeof injection?.result === 'number' ? injection.result : 0;
    const { rulesMatchedInfo } = await chrome.declarativeNetRequest.getMatchedRules({
      tabId,
      minTimeStamp: Math.floor(timeOrigin),
    });
    return countBlocked(rulesMatchedInfo, meta);
  } catch {
    return null;
  }
}
