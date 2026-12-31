// Применение исключений модификаторов (@@…$redirect, @@…$removeparam, @@…$csp, @@…$cookie)
// к правилам. В DNR их нельзя записать allow-правилом — оно разрешило бы и сам запрос, —
// поэтому правило-модификатор сужается (excluded*Domains) или удаляется при сборке.
// Неточность почти всегда в сторону «модифицировать меньше»: исключение с путём снимает
// модификатор со всего хоста, исключение для xhr — со всего правила, если в нём есть xhr.
// Обратный случай один: исключение с $domain= у правила, где main_frame смешан с другими типами,
// сужает правило по странице-источнику, поэтому при переходе на сам сайт модификатор остаётся.
import type { DnrCondition } from './dnr-types.ts';
import type { ListTrace } from './trace.ts';
import { isSameOrSubdomain } from '../shared/domain.ts';
import { patternHost, type ConvertedRule, type ModifierException } from './network.ts';

export interface ModifierExceptionStats {
  /** Правила, удалённые исключениями целиком. */
  dropped: number;
  /** Правила, суженные исключениями. */
  narrowed: number;
}

const union = (list: readonly string[] | undefined, add: readonly string[]): string[] =>
  [...new Set([...(list ?? []), ...add])].sort();

/** Правило относится к самому документу верхнего уровня: домен страницы — requestDomains. */
const isTopDocumentRule = (condition: DnrCondition): boolean =>
  condition.resourceTypes?.length === 1 && condition.resourceTypes[0] === 'main_frame';

/** Убирает домены из списка «где действует»; null — список опустел, правило больше не нужно. */
function withoutDomains(
  condition: DnrCondition,
  field: 'requestDomains' | 'initiatorDomains',
  excludedField: 'excludedRequestDomains' | 'excludedInitiatorDomains',
  domains: readonly string[],
): DnrCondition | null {
  const next = { ...condition };
  const own = next[field];
  const rest: string[] = [];
  for (const domain of domains) {
    if (own?.includes(domain)) {
      next[field] = (next[field] ?? []).filter((d) => d !== domain);
    } else {
      rest.push(domain);
    }
  }
  if (own && next[field]?.length === 0) return null;
  if (rest.length > 0) next[excludedField] = union(next[excludedField], rest);
  return next;
}

/** Отменить модификатор на страницах domains ($domain= исключения). */
function narrowByContext(condition: DnrCondition, domains: readonly string[]): DnrCondition | null {
  return isTopDocumentRule(condition)
    ? withoutDomains(condition, 'requestDomains', 'excludedRequestDomains', domains)
    : withoutDomains(condition, 'initiatorDomains', 'excludedInitiatorDomains', domains);
}

/** Применяет одно исключение; null — правило надо удалить, undefined — не затронуто. */
function applyOne(
  rule: ConvertedRule,
  condition: DnrCondition,
  exception: ModifierException,
): DnrCondition | null | undefined {
  // Исключение только для xhr не трогает правило только для скриптов.
  if (exception.types.length > 0 && condition.resourceTypes) {
    if (!condition.resourceTypes.some((t) => exception.types.includes(t))) return undefined;
  }
  const contexts = exception.includeDomains;
  if (exception.pattern === null) {
    return contexts.length > 0 ? narrowByContext(condition, contexts) : null;
  }

  // Шаблон без хоста (regex, «/path») и путь в исключении $redirect сравниваются точно:
  // иначе исключение для одного файла превратило бы в блокировку все заглушки хоста.
  const host = exception.host;
  if (host === null || (!exception.hostOnly && exception.kind === 'redirect')) {
    if ((condition.urlFilter ?? condition.regexFilter) !== exception.pattern) return undefined;
    return contexts.length > 0 ? narrowByContext(condition, contexts) : null;
  }

  const ruleHost = rule.mergeHost ?? patternHost(condition.urlFilter ?? null);
  // Правило для другого хоста исключение не затрагивает.
  if (ruleHost !== null && !isSameOrSubdomain(host, ruleHost) && !isSameOrSubdomain(ruleHost, host))
    return undefined;
  const requestDomains = condition.requestDomains;
  if (
    requestDomains &&
    !requestDomains.some((d) => isSameOrSubdomain(host, d) || isSameOrSubdomain(d, host))
  ) {
    return undefined;
  }
  if (contexts.length > 0) {
    // «Запросы к host на страницах contexts»: одним условием DNR это записывается, только
    // если правило и так лишь для host. Иначе не трогаем (сузить можно только грубо).
    return ruleHost !== null ? narrowByContext(condition, contexts) : undefined;
  }
  if (ruleHost !== null && isSameOrSubdomain(ruleHost, host)) return null;
  return withoutDomains(condition, 'requestDomains', 'excludedRequestDomains', [host]);
}

export function applyModifierExceptions(
  rules: readonly ConvertedRule[],
  exceptions: readonly ModifierException[],
  stats: ModifierExceptionStats = { dropped: 0, narrowed: 0 },
  trace?: ListTrace,
): ConvertedRule[] {
  if (exceptions.length === 0) return [...rules];
  const byKind = new Map<string, ModifierException[]>();
  for (const e of exceptions) byKind.set(e.kind, [...(byKind.get(e.kind) ?? []), e]);

  const out: ConvertedRule[] = [];
  for (const rule of rules) {
    const modifier = rule.modifier;
    const relevant = modifier
      ? (byKind.get(modifier.kind) ?? []).filter(
          (e) => e.value === null || e.value === modifier.value,
        )
      : [];
    let condition: DnrCondition | null = rule.rule.condition;
    let touched = false;
    for (const exception of relevant) {
      const next = applyOne(rule, condition, exception);
      if (next === undefined) continue;
      touched = true;
      condition = next;
      if (condition === null) break;
    }
    // Там, где модификатор отменён, остаётся блокировка ($redirect = блокировка + подмена).
    // Запасное правило шаблона для entity — тоже шаблон.
    const fallback: ConvertedRule[] =
      touched && rule.fallback
        ? [
            {
              rule: rule.fallback,
              mergeHost: null,
              ...(rule.entities ? { entities: rule.entities } : {}),
            },
          ]
        : [];
    if (touched && rule.fallback) trace?.copy(rule.rule, rule.fallback);
    if (condition === null) {
      trace?.drop(rule.rule, 'modifier-exception');
      stats.dropped++;
      out.push(...fallback);
      continue;
    }
    if (touched) {
      stats.narrowed++;
      // Суженное правило больше не «||host^» без условий — сливать его нельзя.
      const narrowed = { ...rule.rule, condition };
      trace?.copy(rule.rule, narrowed);
      out.push({ ...rule, rule: narrowed, mergeHost: null }, ...fallback);
    } else {
      out.push(rule);
    }
  }
  return out;
}
