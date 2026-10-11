// Число заблокированных запросов на текущей странице вкладки и разбивка по спискам (для popup).
//
// Без declarativeNetRequestFeedback текст значка прочитать нельзя (getBadgeText вернёт заглушку),
// поэтому используется getMatchedRules. Он доступен благодаря activeTab, который Chrome выдаёт при
// открытии popup. Чтобы не считать блокировки предыдущей страницы вкладки, берётся только то, что
// сработало после начала загрузки текущего документа (performance.timeOrigin).
//
// getMatchedRules сообщает только номер правила и его ruleset — адресов запросов в нём нет. Запрос,
// который заблокировали бы правила нескольких списков, засчитывается одному: тому, чьё правило
// выбрал Chrome.
import { DYNAMIC_RULESET_ID } from '../shared/entity-rules.ts';
import type { FiltersMeta } from '../shared/filters-meta.ts';

export interface BlockedBreakdown {
  readonly total: number;
  /**
   * Сколько запросов заблокировал каждый список (id списка) и динамические правила для доменов
   * site.* (DYNAMIC_RULESET_ID). Только ненулевые, по убыванию; при равенстве — в порядке списков.
   */
  readonly lists: readonly { readonly id: string; readonly count: number }[];
}

export function blockedBreakdown(
  matched: readonly chrome.declarativeNetRequest.MatchedRuleInfo[],
  meta: FiltersMeta,
): BlockedBreakdown {
  const blockMaxId = new Map<string, number>(meta.lists.map((l) => [l.id, l.blockMaxId]));
  const entity = meta.entityRules;
  // Порядок ключей — порядок списков, динамические правила — в конце.
  const counts = new Map<string, number>(
    [...blockMaxId.keys(), DYNAMIC_RULESET_ID].map((id) => [id, 0]),
  );
  for (const { rule } of matched) {
    let blocking: boolean;
    if (rule.rulesetId === DYNAMIC_RULESET_ID) {
      // Динамические правила: блокирующие — только правила для entity-доменов из этого диапазона
      // id; правило области действия защиты (id 1) — исключение.
      blocking = rule.ruleId >= entity.firstId && rule.ruleId <= entity.blockMaxId;
    } else {
      const max = blockMaxId.get(rule.rulesetId);
      // Правила с id ≤ blockMaxId — блокирующие; остальные — исключения и модификаторы.
      blocking = max !== undefined && rule.ruleId <= max;
    }
    if (blocking) counts.set(rule.rulesetId, (counts.get(rule.rulesetId) ?? 0) + 1);
  }
  const lists = [...counts]
    .filter(([, count]) => count > 0)
    .map(([id, count]) => ({ id, count }))
    // Сортировка устойчива: при равном числе сохраняется порядок списков.
    .sort((a, b) => b.count - a.count);
  return { total: lists.reduce((sum, list) => sum + list.count, 0), lists };
}

export function countBlocked(
  matched: readonly chrome.declarativeNetRequest.MatchedRuleInfo[],
  meta: FiltersMeta,
): number {
  return blockedBreakdown(matched, meta).total;
}

/** null — узнать не удалось (служебная страница, нет доступа, исчерпана квота). */
export async function blockedOnPage(
  tabId: number,
  meta: FiltersMeta,
): Promise<BlockedBreakdown | null> {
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
    return blockedBreakdown(rulesMatchedInfo, meta);
  } catch {
    return null;
  }
}
