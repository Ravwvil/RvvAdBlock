// Шаблоны сетевых правил для entity-доменов («site.*» в $domain=). Конвертер делает из такого
// фильтра правило DNR с доменом-заглушкой; здесь заглушка вырезается, и остаётся шаблон, по
// которому service worker создаёт динамическое правило для запомненных хостов
// (src/shared/entity-rules.ts, src/background/entity-rules.ts).
import type {
  EntityDomainField,
  EntityRulesFile,
  EntityRuleTemplate,
} from '../shared/entity-rules.ts';
import type { FilterListId } from '../shared/filter-lists.ts';
import { isBlockingRule, type DnrCondition, type DnrRuleDraft } from './dnr-types.ts';
import { applyModifierExceptions } from './modifier-exceptions.ts';
import { ENTITY_PLACEHOLDER, type ConvertedRule, type ModifierException } from './network.ts';
import { stableStringify } from '../shared/stable-json.ts';
import { resolveRedirectRules, type BlockedHosts } from './ruleset.ts';

export interface EntityRulesInput {
  readonly id: FilterListId;
  readonly rules: readonly ConvertedRule[];
}

export interface EntityRulesOptions {
  readonly modifierExceptions?: readonly ModifierException[];
  readonly blockedHosts?: BlockedHosts;
}

/** Правила-шаблоны для entity: в статический ruleset они не входят. */
export const isEntityRule = (rule: ConvertedRule): boolean => rule.entities !== undefined;

/** В каком поле условия стоит домен-заглушка; null — её нет (такое правило шаблоном не станет). */
function placeholderField(condition: DnrCondition): EntityDomainField | null {
  for (const field of ['initiatorDomains', 'requestDomains'] as const) {
    const domains = condition[field];
    if (domains?.length === 1 && domains[0] === ENTITY_PLACEHOLDER) return field;
  }
  return null;
}

function toTemplate(list: FilterListId, item: ConvertedRule): EntityRuleTemplate | null {
  const field = placeholderField(item.rule.condition);
  if (field === null || !item.entities) return null;
  const { [field]: _placeholder, ...condition } = item.rule.condition;
  const rule: DnrRuleDraft = { ...item.rule, condition };
  return { list, entities: [...item.entities].sort(), field, rule };
}

/**
 * Шаблоны всех списков одним файлом: сначала блокирующие (block и подмена на заглушку), затем
 * остальные; внутри — порядок списков и фильтров. К шаблонам применяются те же исключения
 * модификаторов и проверка $redirect-rule, что и к обычным правилам.
 */
export function buildEntityRules(
  lists: readonly EntityRulesInput[],
  options: EntityRulesOptions = {},
): EntityRulesFile {
  const blocking: EntityRuleTemplate[] = [];
  const other: EntityRuleTemplate[] = [];
  for (const { id, rules } of lists) {
    const resolved = resolveRedirectRules(
      rules.filter(isEntityRule),
      options.blockedHosts ?? new Map(),
    );
    const seen = new Set<string>();
    for (const item of applyModifierExceptions(resolved.rules, options.modifierExceptions ?? [])) {
      const template = toTemplate(id, item);
      if (template === null) continue;
      const key = stableStringify(template);
      if (seen.has(key)) continue;
      seen.add(key);
      (isBlockingRule(item.rule) ? blocking : other).push(template);
    }
  }
  return { templates: [...blocking, ...other], blockCount: blocking.length };
}
