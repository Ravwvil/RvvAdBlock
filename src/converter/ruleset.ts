// Сборка статического ruleset: исключения модификаторов, слияние «||host^» в requestDomains,
// слияние $removeparam с одинаковым условием, дедупликация, присвоение id.
import { isBlockingRule, type DnrCondition, type DnrRule, type DnrRuleDraft } from './dnr-types.ts';
import { applyModifierExceptions, type ModifierExceptionStats } from './modifier-exceptions.ts';
import { hostnameChain } from '../shared/domain.ts';
import { stableStringify } from '../shared/stable-json.ts';
import type { ConvertedRule, ModifierException } from './network.ts';
import type { ListTrace } from './trace.ts';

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
  /** Правила $redirect-rule, отброшенные, потому что запросы к их хосту не блокируются всегда. */
  redirectRuleDropped: number;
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

/** Когда запросы к хосту блокируются всегда: любые или только с других сайтов. */
export type BlockedHosts = ReadonlyMap<string, 'any' | 'thirdParty'>;

export interface BuildRulesetOptions {
  readonly trace?: ListTrace;
  /** Исключения модификаторов из всех встроенных списков. */
  readonly modifierExceptions?: readonly ModifierException[];
  /** Хосты, которые блокируются всегда (blockedHosts по всем спискам) — для $redirect-rule. */
  readonly blockedHosts?: BlockedHosts;
}

/**
 * Хосты, запросы к которым блокируются всегда: фильтр «||host^» без условий или только с
 * $third-party. Собирается по всем спискам: $redirect-rule одного списка рассчитан на
 * блокировки из других. Выключит ли пользователь блокирующий список, при сборке неизвестно —
 * тогда подмена срабатывает без блокировки (ограничение описано в README).
 */
export function blockedHosts(lists: readonly (readonly ConvertedRule[])[]): BlockedHosts {
  const hosts = new Map<string, 'any' | 'thirdParty'>();
  for (const rules of lists) {
    for (const { rule, mergeHost } of rules) {
      if (mergeHost === null || rule.action.type !== 'block') continue;
      const { urlFilter, domainType, ...rest } = rule.condition;
      if (urlFilter === undefined || Object.keys(rest).length > 0) continue;
      if (domainType === 'firstParty') continue;
      const scope = domainType === 'thirdParty' ? 'thirdParty' : 'any';
      if (scope === 'any' || !hosts.has(mergeHost)) hosts.set(mergeHost, scope);
    }
  }
  return hosts;
}

/**
 * $redirect-rule означает «подменить, только если запрос заблокирован». В DNR это выразимо лишь
 * там, где блокировка безусловна: хост правила (или его родительский домен) блокируется всегда.
 * Тогда подмена срабатывает ровно на тех же запросах, что и в uBO. Остальные правила
 * отбрасываются: без блокирующего фильтра они подменяли бы обычные ресурсы сайтов.
 */
export function resolveRedirectRules(
  rules: readonly ConvertedRule[],
  blocked: BlockedHosts,
  trace?: ListTrace,
): { rules: ConvertedRule[]; dropped: number } {
  const out: ConvertedRule[] = [];
  let dropped = 0;
  for (const item of rules) {
    if (item.onlyIfBlocked === undefined) {
      out.push(item);
      continue;
    }
    const scope = hostnameChain(item.onlyIfBlocked)
      .map((host) => blocked.get(host))
      .find((value) => value !== undefined);
    const domainType = item.rule.condition.domainType;
    if (scope === undefined || (scope === 'thirdParty' && domainType === 'firstParty')) {
      trace?.drop(item.rule, 'redirect-rule-dropped');
      dropped++;
      continue;
    }
    // Хост блокируется только для запросов с других сайтов — подмена ограничивается ими же.
    if (scope === 'thirdParty' && domainType === undefined) {
      const rule: DnrRuleDraft = {
        ...item.rule,
        condition: { ...item.rule.condition, domainType: 'thirdParty' },
      };
      trace?.copy(item.rule, rule);
      out.push({ ...item, rule });
    } else {
      out.push(item);
    }
  }
  return { rules: out, dropped };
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
function mergeRemoveparam(
  drafts: { draft: DnrRuleDraft; order: number }[],
  trace?: ListTrace,
): typeof drafts {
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
    if (group) {
      params.forEach((p) => group.params.add(p));
      trace?.merge(group.draft, item.draft, group.params.size > 1 ? 'removeParams' : 'duplicate');
    } else groups.set(key, { ...item, params: new Set(params) });
  }
  for (const group of groups.values()) {
    const removeParams = [...group.params].sort();
    const draft: DnrRuleDraft = {
      ...group.draft,
      action: { type: 'redirect', redirect: { transform: { queryTransform: { removeParams } } } },
    };
    trace?.copy(group.draft, draft);
    out.push({ draft, order: group.order });
  }
  return out;
}

export function buildRuleset(
  input: readonly ConvertedRule[],
  options: BuildRulesetOptions = {},
): BuiltRuleset {
  const { trace } = options;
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
    redirectRuleDropped: 0,
  };
  // Шаблоны правил для entity («site.*») собираются отдельно — см. entity-rules.ts.
  const own = input.filter((item) => item.entities === undefined);
  const resolved = resolveRedirectRules(own, options.blockedHosts ?? new Map(), trace);
  stats.redirectRuleDropped = resolved.dropped;
  const converted = applyModifierExceptions(
    resolved.rules,
    options.modifierExceptions ?? [],
    stats.modifierExceptions,
    trace,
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
    if (group) {
      group.hosts.add(mergeHost);
      trace?.merge(group.original, rule, group.hosts.size > 1 ? 'requestDomains' : 'duplicate');
    } else groups.set(key, { template, original: rule, hosts: new Set([mergeHost]), order });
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
    const draft = { ...group.template, condition };
    trace?.copy(group.original, draft);
    drafts.push({ draft, order: group.order });
  }
  drafts = mergeRemoveparam(drafts, trace);

  // 2. Дедупликация и порядок: сначала блокирующие правила, затем остальные; внутри — порядок
  //    в списке.
  drafts.sort((a, b) => a.order - b.order);
  const seen = new Map<string, DnrRuleDraft>();
  const blocking: DnrRuleDraft[] = [];
  const other: DnrRuleDraft[] = [];
  for (const { draft } of drafts) {
    const key = stableStringify(draft);
    const previous = seen.get(key);
    if (previous) {
      trace?.merge(previous, draft, 'duplicate');
      stats.duplicates++;
      continue;
    }
    seen.set(key, draft);
    (isBlockingRule(draft) ? blocking : other).push(draft);
  }

  // 3. id по порядку: блокирующие правила — 1…blockMaxId.
  const rules: DnrRule[] = [...blocking, ...other].map((draft, index) => {
    trace?.assign(draft, index + 1);
    return {
      id: index + 1,
      priority: draft.priority,
      action: draft.action,
      condition: draft.condition,
    };
  });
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
