// Сборка статического ruleset: исключения модификаторов, слияние «||host^» в requestDomains,
// слияние $removeparam с одинаковым условием, дедупликация, присвоение id.
import { isBlockingRule, type DnrCondition, type DnrRule, type DnrRuleDraft } from './dnr-types.ts';
import { applyModifierExceptions, type ModifierExceptionStats } from './modifier-exceptions.ts';
import type { ConvertedRule, ModifierException } from './network.ts';

export interface RulesetStats {
  rules: number;
  block: number;
  allow: number;
  allowAllRequests: number;
  /** Перенаправления на заглушки ($redirect). */
  redirect: number;
  /** Удаление параметров из URL ($removeparam). */
  removeparam: number;
  /** Изменение заголовков ($csp, $permissions, $cookie). */
  modifyHeaders: number;
  regex: number;
  /** Сколько правил «||host^» слито в правила с requestDomains. */
  mergedFilters: number;
  /** Во сколько правил они слились. */
  mergedRules: number;
  /** Домены, убранные из requestDomains, потому что там уже есть родительский домен. */
  redundantDomains: number;
  duplicates: number;
  /** Правила-модификаторы, удалённые или суженные исключениями (@@…$redirect и т. п.). */
  modifierExceptions: ModifierExceptionStats;
}

export interface BuiltRuleset {
  readonly rules: DnrRule[];
  /**
   * Правила с id от 1 до blockMaxId блокируют запрос (block или подмена на заглушку),
   * выше — остальные (удаление параметров, заголовки, исключения).
   */
  readonly blockMaxId: number;
  readonly stats: RulesetStats;
}

export interface BuildRulesetOptions {
  /** Исключения модификаторов из всех встроенных списков. */
  readonly modifierExceptions?: readonly ModifierException[];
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

/** Параметры, которые удаляет правило $removeparam=имя (null — правило другого вида). */
function removedParams(rule: DnrRuleDraft): string[] | null {
  if (rule.action.type !== 'redirect') return null;
  return rule.action.redirect.transform?.queryTransform?.removeParams ?? null;
}

/** Правила $removeparam с одинаковым условием сливаются в одно со списком параметров. */
function mergeRemoveparam(drafts: { draft: DnrRuleDraft; order: number }[]): typeof drafts {
  const groups = new Map<string, { draft: DnrRuleDraft; order: number; params: Set<string> }>();
  const out: typeof drafts = [];
  for (const item of drafts) {
    const params = removedParams(item.draft);
    if (!params) {
      out.push(item);
      continue;
    }
    const key = stableStringify({ priority: item.draft.priority, condition: item.draft.condition });
    const group = groups.get(key);
    if (group) params.forEach((p) => group.params.add(p));
    else groups.set(key, { ...item, params: new Set(params) });
  }
  for (const group of groups.values()) {
    const removeParams = [...group.params].sort();
    out.push({
      draft: {
        ...group.draft,
        action: { type: 'redirect', redirect: { transform: { queryTransform: { removeParams } } } },
      },
      order: group.order,
    });
  }
  return out;
}

export function buildRuleset(
  input: readonly ConvertedRule[],
  options: BuildRulesetOptions = {},
): BuiltRuleset {
  const stats: RulesetStats = {
    rules: 0,
    block: 0,
    allow: 0,
    allowAllRequests: 0,
    redirect: 0,
    removeparam: 0,
    modifyHeaders: 0,
    regex: 0,
    mergedFilters: 0,
    mergedRules: 0,
    redundantDomains: 0,
    duplicates: 0,
    modifierExceptions: { dropped: 0, narrowed: 0 },
  };
  const converted = applyModifierExceptions(
    input,
    options.modifierExceptions ?? [],
    stats.modifierExceptions,
  );

  // 1. Группируем «||host^» по всем прочим полям правила.
  interface Group {
    readonly template: DnrRuleDraft;
    readonly original: DnrRuleDraft;
    readonly hosts: Set<string>;
    readonly order: number;
  }
  const groups = new Map<string, Group>();
  let drafts: { draft: DnrRuleDraft; order: number }[] = [];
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
  drafts = mergeRemoveparam(drafts);

  // 2. Дедупликация и порядок: сначала блокирующие правила, затем остальные; внутри — порядок
  //    в списке.
  drafts.sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  const blocking: DnrRuleDraft[] = [];
  const other: DnrRuleDraft[] = [];
  for (const { draft } of drafts) {
    const key = stableStringify(draft);
    if (seen.has(key)) {
      stats.duplicates++;
      continue;
    }
    seen.add(key);
    (isBlockingRule(draft) ? blocking : other).push(draft);
  }

  // 3. id по порядку: блокирующие правила — 1…blockMaxId.
  const rules: DnrRule[] = [...blocking, ...other].map((draft, index) => ({
    id: index + 1,
    priority: draft.priority,
    action: draft.action,
    condition: draft.condition,
  }));
  for (const rule of rules) {
    if (rule.action.type === 'redirect') {
      if (rule.action.redirect.extensionPath !== undefined) stats.redirect++;
      else stats.removeparam++;
    } else {
      stats[rule.action.type]++;
    }
    if (rule.condition.regexFilter !== undefined) stats.regex++;
  }
  stats.rules = rules.length;
  return { rules, blockMaxId: blocking.length, stats };
}
