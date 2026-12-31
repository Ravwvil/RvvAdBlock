// Карта происхождения статических правил и шаблонов только для локального отчёта разработчика.
// Ключи — сами черновики DNR. В сериализуемые объекты сборки ничего не добавляется.
import type { BadfilterSource, BadfilterVerdict } from './badfilter.ts';
import type { DnrRuleDraft } from './dnr-types.ts';
import type { NetworkConversion } from './network.ts';
import type { EntityRuleTemplate } from '../shared/entity-rules.ts';
import { isSkip, skipKey, type Skip } from './reasons.ts';

interface RuleLink {
  readonly ruleId: number;
  readonly action: string;
  readonly sourceCount: number;
  readonly mergedBy?: 'requestDomains' | 'removeParams' | 'duplicate';
}

export interface TraceEntry {
  readonly rulesetId: string;
  readonly line: number;
  readonly text: string;
  readonly category: 'network' | 'cosmetic' | 'scriptlet' | 'conditional';
  reason?: string;
  badfilters?: readonly BadfilterSource[];
  rewritten?: string;
  /** Результаты сетевых фильтров, которые сами по себе не получают статический id. */
  hostExceptions?: NetworkConversion['hostExceptions'];
  modifierExceptions?: NetworkConversion['modifierExceptions'];
  popups?: NetworkConversion['popups'];
  entities?: readonly string[];
  rules?: RuleLink[];
}

export class ListTrace {
  readonly entries: TraceEntry[] = [];
  readonly templates = new WeakMap<EntityRuleTemplate, Set<TraceEntry>>();
  private readonly rulesetId: string;
  private readonly sources = new WeakMap<DnrRuleDraft, TraceEntry[]>();
  private readonly merges = new WeakMap<DnrRuleDraft, RuleLink['mergedBy']>();

  constructor(rulesetId: string) {
    this.rulesetId = rulesetId;
  }

  record(
    line: number,
    text: string,
    category: TraceEntry['category'],
    result?: Skip | NetworkConversion,
    verdict?: BadfilterVerdict,
  ): void {
    const entry: TraceEntry = { rulesetId: this.rulesetId, line, text, category };
    this.entries.push(entry);
    if (category === 'conditional') entry.reason = 'conditional-excluded';
    if (verdict?.sources) entry.badfilters = verdict.sources;
    if (verdict && 'rewrite' in verdict) entry.rewritten = verdict.rewrite;
    if (isSkip(result)) entry.reason = skipKey(result);
    else if (result) {
      if (result.hostExceptions.length) entry.hostExceptions = result.hostExceptions;
      if (result.modifierExceptions.length) entry.modifierExceptions = result.modifierExceptions;
      if (result.popups.length) entry.popups = result.popups;
      for (const item of result.rules) {
        if (item.entities) entry.entities = item.entities;
        this.sources.set(item.rule, [entry]);
      }
    }
  }

  /** До сортировки шаблонов номер ещё неизвестен. У дублей общий объект шаблона. */
  assignTemplate(draft: DnrRuleDraft, template: EntityRuleTemplate): void {
    const sources = this.templates.get(template) ?? new Set<TraceEntry>();
    for (const entry of this.get(draft)) sources.add(entry);
    this.templates.set(template, sources);
  }

  /** Сужение, подмена черновика или дополнительная блокировка вместо перенаправления. */
  copy(original: DnrRuleDraft, next: DnrRuleDraft): void {
    this.sources.set(next, this.get(original).slice());
    this.merges.set(next, this.merges.get(original));
  }

  drop(draft: DnrRuleDraft, reason: 'redirect-rule-dropped' | 'modifier-exception'): void {
    for (const entry of this.get(draft)) entry.reason = reason;
  }

  merge(target: DnrRuleDraft, other: DnrRuleDraft, by: NonNullable<RuleLink['mergedBy']>): void {
    if (by !== 'duplicate' || !this.merges.get(target)) this.merges.set(target, by);
    const sources = this.get(target);
    for (const entry of this.get(other)) sources.push(entry);
  }

  assign(draft: DnrRuleDraft, ruleId: number): void {
    const entries = new Set(this.get(draft));
    const mergedBy = this.merges.get(draft);
    const link: RuleLink = {
      ruleId,
      action: draft.action.type,
      sourceCount: entries.size,
      ...(mergedBy ? { mergedBy } : {}),
    };
    for (const entry of entries) (entry.rules ??= []).push(link);
  }

  private get(draft: DnrRuleDraft): TraceEntry[] {
    const entries = this.sources.get(draft);
    if (!entries) throw new Error(`Утерян источник правила в ${this.rulesetId}`);
    return entries;
  }
}
