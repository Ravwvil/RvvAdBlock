// Сборка статического ruleset: слияние «||host^» в requestDomains, дедупликация, присвоение id.
import type { DnrCondition, DnrRule, DnrRuleDraft } from './dnr-types.ts';
import type { ConvertedRule } from './network.ts';

export interface RulesetStats {
  rules: number;
  block: number;
  allow: number;
  allowAllRequests: number;
  regex: number;
  /** Сколько правил «||host^» слито в правила с requestDomains. */
  mergedFilters: number;
  /** Во сколько правил они слились. */
  mergedRules: number;
  /** Домены, убранные из requestDomains, потому что там уже есть родительский домен. */
  redundantDomains: number;
  duplicates: number;
}

export interface BuiltRuleset {
  readonly rules: DnrRule[];
  /** Правила с id от 1 до blockMaxId — блокирующие; выше — allow/allowAllRequests. */
  readonly blockMaxId: number;
  readonly stats: RulesetStats;
}

/** JSON с отсортированными ключами — ключ для группировки и дедупликации. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return (
      '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + stableStringify(v)).join(',') + '}'
    );
  }
  return JSON.stringify(value);
}

/** Убирает домены, у которых в наборе уже есть родительский домен. */
function dropRedundantDomains(hosts: Set<string>): string[] {
  const result: string[] = [];
  for (const host of hosts) {
    let covered = false;
    for (let dot = host.indexOf('.'); dot >= 0; dot = host.indexOf('.', dot + 1)) {
      if (hosts.has(host.slice(dot + 1))) {
        covered = true;
        break;
      }
    }
    if (!covered) result.push(host);
  }
  return result.sort();
}

export function buildRuleset(converted: readonly ConvertedRule[]): BuiltRuleset {
  const stats: RulesetStats = {
    rules: 0,
    block: 0,
    allow: 0,
    allowAllRequests: 0,
    regex: 0,
    mergedFilters: 0,
    mergedRules: 0,
    redundantDomains: 0,
    duplicates: 0,
  };

  // 1. Группируем «||host^» по всем прочим полям правила.
  interface Group {
    readonly template: DnrRuleDraft;
    readonly original: DnrRuleDraft;
    readonly hosts: Set<string>;
    readonly order: number;
  }
  const groups = new Map<string, Group>();
  const drafts: { draft: DnrRuleDraft; order: number }[] = [];
  converted.forEach(({ rule, mergeHost }, order) => {
    if (mergeHost === null) {
      drafts.push({ draft: rule, order });
      return;
    }
    const { urlFilter, ...rest } = rule.condition;
    const template: DnrRuleDraft = { ...rule, condition: rest };
    const key = stableStringify(template);
    const group = groups.get(key);
    if (group) group.hosts.add(mergeHost);
    else groups.set(key, { template, original: rule, hosts: new Set([mergeHost]), order });
  });

  for (const group of groups.values()) {
    if (group.hosts.size === 1) {
      drafts.push({ draft: group.original, order: group.order });
      continue;
    }
    const domains = dropRedundantDomains(group.hosts);
    stats.mergedFilters += group.hosts.size;
    stats.mergedRules += 1;
    stats.redundantDomains += group.hosts.size - domains.length;
    const condition: DnrCondition = { ...group.template.condition, requestDomains: domains };
    drafts.push({ draft: { ...group.template, condition }, order: group.order });
  }

  // 2. Дедупликация и порядок: сначала block, затем исключения; внутри — порядок в списке.
  drafts.sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  const block: DnrRuleDraft[] = [];
  const allow: DnrRuleDraft[] = [];
  for (const { draft } of drafts) {
    const key = stableStringify(draft);
    if (seen.has(key)) {
      stats.duplicates++;
      continue;
    }
    seen.add(key);
    (draft.action.type === 'block' ? block : allow).push(draft);
  }

  // 3. id по порядку: блокирующие правила — 1…blockMaxId.
  const rules: DnrRule[] = [...block, ...allow].map((draft, index) => ({
    id: index + 1,
    priority: draft.priority,
    action: draft.action,
    condition: draft.condition,
  }));
  for (const rule of rules) {
    stats[rule.action.type]++;
    if (rule.condition.regexFilter !== undefined) stats.regex++;
  }
  stats.rules = rules.length;
  return { rules, blockMaxId: block.length, stats };
}
