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
  /** Включён в манифесте (по умолчанию — да). */
  readonly enabled?: boolean;
}

/**
 * Какие rulesets включить в манифесте: по порядку, пока их сумма укладывается в гарантированный
 * минимум. Тогда установке не нужен общий лимит Chrome и предупреждений не будет; остальные
 * списки включает service worker, если в общем лимите есть место.
 */
export function manifestEnabled(
  rulesets: readonly {
    readonly id: string;
    readonly ruleCount: number;
    readonly wanted: boolean;
  }[],
  budget = GUARANTEED_MINIMUM_STATIC_RULES,
): Set<string> {
  const enabled = new Set<string>();
  let used = 0;
  for (const ruleset of rulesets) {
    if (!ruleset.wanted || used + ruleset.ruleCount > budget) continue;
    used += ruleset.ruleCount;
    enabled.add(ruleset.id);
  }
  return enabled;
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

const DOMAIN_FIELDS = [
  'initiatorDomains',
  'excludedInitiatorDomains',
  'requestDomains',
  'excludedRequestDomains',
] as const;

const HEADER_NAME_RE = /^[a-z0-9-]+$/;

function validateAction(where: string, rule: DnrRule, errors: string[]): void {
  const { action } = rule;
  if (action.type === 'redirect') {
    const { extensionPath, transform } = action.redirect;
    if ((extensionPath === undefined) === (transform === undefined)) {
      errors.push(`${where}: redirect должен задавать ровно одно из extensionPath и transform`);
    }
    if (extensionPath !== undefined && !extensionPath.startsWith('/')) {
      errors.push(`${where}: extensionPath должен начинаться с «/»`);
    }
    const params = transform?.queryTransform?.removeParams;
    if (params !== undefined && (params.length === 0 || params.some((p) => p === ''))) {
      errors.push(`${where}: пустой removeParams`);
    }
  }
  if (action.type === 'modifyHeaders') {
    const request = action.requestHeaders ?? [];
    const response = action.responseHeaders ?? [];
    if (request.length === 0 && response.length === 0) {
      errors.push(`${where}: modifyHeaders без заголовков`);
    }
    for (const info of [...request, ...response]) {
      if (!HEADER_NAME_RE.test(info.header)) errors.push(`${where}: заголовок «${info.header}»`);
      if ((info.operation === 'remove') !== (info.value === undefined)) {
        errors.push(`${where}: value нужен для append/set и запрещён для remove`);
      }
    }
    // append для заголовков запроса Chrome разрешает только для короткого списка — не генерируем.
    if (request.some((info) => info.operation === 'append')) {
      errors.push(`${where}: append для заголовка запроса`);
    }
  }
}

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
  if (condition.requestMethods && condition.excludedRequestMethods) {
    errors.push(`${where}: requestMethods и excludedRequestMethods одновременно`);
  }
  validateAction(where, rule, errors);
  if (rule.action.type === 'allowAllRequests') {
    const types = condition.resourceTypes ?? [];
    if (types.length === 0 || types.some((t) => t !== 'main_frame' && t !== 'sub_frame')) {
      errors.push(`${where}: allowAllRequests допускает только main_frame/sub_frame`);
    }
  }
}

export function checkStaticLimits(rulesets: readonly RulesetForLimits[]): LimitsResult {
  const errors: string[] = [];
  const enabledRules = rulesets
    .filter((r) => r.enabled !== false)
    .reduce((sum, r) => sum + r.rules.length, 0);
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
      // Только включённые в манифесте: остальные списки включаются из общего лимита Chrome.
      name: 'GUARANTEED_MINIMUM_STATIC_RULES',
      used: enabledRules,
      limit: GUARANTEED_MINIMUM_STATIC_RULES,
    },
    { name: 'MAX_NUMBER_OF_REGEX_RULES', used: totalRegex, limit: MAX_NUMBER_OF_REGEX_RULES },
  ];
  for (const { name, used, limit } of usage) {
    if (used > limit) {
      errors.push(
        `Превышен лимит DNR ${name}: ${used} при максимуме ${limit}. ` +
          `Уберите часть списков из src/shared/filter-lists.ts или сократите число правил.`,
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
