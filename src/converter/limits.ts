// Проверка лимитов declarativeNetRequest и структуры правил перед записью rulesets.
// Сборка падает, если хотя бы одна проверка не пройдена.
import {
  GUARANTEED_MINIMUM_STATIC_RULES,
  MAX_NUMBER_OF_ENABLED_STATIC_RULESETS,
  MAX_NUMBER_OF_REGEX_RULES,
  MAX_NUMBER_OF_STATIC_RULESETS,
} from '../shared/dnr-limits.ts';
import type { DnrRule } from './dnr-types.ts';

export interface RulesetForLimits {
  readonly id: string;
  readonly rules: readonly DnrRule[];
}

export interface LimitUsage {
  readonly name: string;
  readonly used: number;
  readonly limit: number;
}

export interface LimitsResult {
  readonly usage: LimitUsage[];
  readonly errors: string[];
}

const DOMAIN_FIELDS = ['initiatorDomains', 'excludedInitiatorDomains', 'requestDomains'] as const;

function validateRule(rulesetId: string, rule: DnrRule, errors: string[]): void {
  const where = `ruleset "${rulesetId}", правило ${rule.id}`;
  const { condition } = rule;
  if (!Number.isInteger(rule.id) || rule.id < 1) errors.push(`${where}: id должен быть целым ≥ 1`);
  if (!Number.isInteger(rule.priority) || rule.priority < 1) {
    errors.push(`${where}: priority должен быть целым ≥ 1`);
  }
  if (condition.urlFilter !== undefined && condition.regexFilter !== undefined) {
    errors.push(`${where}: urlFilter и regexFilter одновременно`);
  }
  if (condition.urlFilter !== undefined) {
    if (condition.urlFilter === '') errors.push(`${where}: пустой urlFilter`);
    if (/[^\x21-\x7e]/.test(condition.urlFilter)) {
      errors.push(`${where}: urlFilter должен состоять из видимых ASCII-символов`);
    }
    if (condition.urlFilter.startsWith('||*')) errors.push(`${where}: urlFilter начинается с ||*`);
  }
  for (const field of DOMAIN_FIELDS) {
    const domains = condition[field];
    if (domains === undefined) continue;
    if (domains.length === 0) errors.push(`${where}: пустой ${field}`);
    if (domains.some((d) => d !== d.toLowerCase() || /[^\x21-\x7e]/.test(d))) {
      errors.push(`${where}: ${field} должен быть в нижнем регистре и punycode`);
    }
  }
  if (condition.resourceTypes && condition.excludedResourceTypes) {
    errors.push(`${where}: resourceTypes и excludedResourceTypes одновременно`);
  }
  if (rule.action.type === 'allowAllRequests') {
    const types = condition.resourceTypes ?? [];
    if (types.length === 0 || types.some((t) => t !== 'main_frame' && t !== 'sub_frame')) {
      errors.push(`${where}: allowAllRequests допускает только main_frame/sub_frame`);
    }
  }
}

export function checkStaticLimits(rulesets: readonly RulesetForLimits[]): LimitsResult {
  const errors: string[] = [];
  const totalRules = rulesets.reduce((sum, r) => sum + r.rules.length, 0);
  const totalRegex = rulesets.reduce(
    (sum, r) => sum + r.rules.filter((rule) => rule.condition.regexFilter !== undefined).length,
    0,
  );

  const usage: LimitUsage[] = [
    {
      name: 'MAX_NUMBER_OF_STATIC_RULESETS',
      used: rulesets.length,
      limit: MAX_NUMBER_OF_STATIC_RULESETS,
    },
    {
      // Любую комбинацию списков можно включить одновременно, поэтому сравниваем со всеми.
      name: 'MAX_NUMBER_OF_ENABLED_STATIC_RULESETS',
      used: rulesets.length,
      limit: MAX_NUMBER_OF_ENABLED_STATIC_RULESETS,
    },
    {
      name: 'GUARANTEED_MINIMUM_STATIC_RULES',
      used: totalRules,
      limit: GUARANTEED_MINIMUM_STATIC_RULES,
    },
    { name: 'MAX_NUMBER_OF_REGEX_RULES', used: totalRegex, limit: MAX_NUMBER_OF_REGEX_RULES },
  ];
  for (const { name, used, limit } of usage) {
    if (used > limit) {
      errors.push(
        `Превышен лимит DNR ${name}: ${used} при максимуме ${limit}. ` +
          `Отключите часть списков в src/shared/filter-lists.ts или сократите число правил.`,
      );
    }
  }

  const ids = new Set<string>();
  for (const ruleset of rulesets) {
    if (ids.has(ruleset.id)) errors.push(`Повторяющийся id ruleset: ${ruleset.id}`);
    ids.add(ruleset.id);
    const ruleIds = new Set<number>();
    for (const rule of ruleset.rules) {
      if (ruleIds.has(rule.id)) errors.push(`ruleset "${ruleset.id}": повторяется id ${rule.id}`);
      ruleIds.add(rule.id);
      validateRule(ruleset.id, rule, errors);
    }
  }
  return { usage, errors };
}
