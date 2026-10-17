// Текстовый отчёт конвертера: сколько сконвертировано и сколько пропущено, по причинам.
import type { CategoryStats, ListStats } from './compile.ts';
import type { CosmeticListStats } from './cosmetic-build.ts';
import type { LimitsResult } from './limits.ts';
import type { PopupListStats } from './popup.ts';
import { SKIP_REASONS, type SkipReason } from './reasons.ts';
import type { RulesetStats } from './ruleset.ts';

/** Итог сборки бандлов скриптлетов списка (scripts/lib/scriptlet-bundles.ts). */
export interface ScriptletReport {
  /** Разных вызовов (скриптлет + аргументы). */
  calls: number;
  /** Ключей-хостов в таблицах. */
  hosts: number;
  /** Бандлов по видам: общих, по скриптлетам, для entity и «host>>». */
  bundles: { all: number; hosts: number; dynamic: number };
  /** Размер бандлов, байт. */
  bytes: number;
}

export interface ListReport {
  readonly id: string;
  readonly title: string;
  readonly version: string | null;
  readonly stats: ListStats;
  readonly ruleset: RulesetStats;
  readonly popups?: PopupListStats;
  readonly cosmetic?: CosmeticListStats;
  readonly scriptlets?: ScriptletReport;
}

const percent = (part: number, total: number): string =>
  total === 0 ? '—' : `${((part / total) * 100).toFixed(1)}%`;

function describe(key: string): string {
  const reason = key.split(':')[0] as SkipReason;
  return SKIP_REASONS[reason] ?? '';
}

function skippedLines(title: string, category: CategoryStats): string[] {
  const entries = Object.entries(category.skipped).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return [];
  return [
    `  Пропущено (${title}):`,
    ...entries.map(
      ([key, count]) => `    ${key.padEnd(34)} ${String(count).padStart(6)}  ${describe(key)}`,
    ),
  ];
}

function categoryLine(label: string, c: CategoryStats): string {
  const skipped = c.total - c.converted;
  return (
    `  ${label.padEnd(18)} ${String(c.total).padStart(6)}, принято ${c.converted} ` +
    `(${percent(c.converted, c.total)}), пропущено ${skipped}`
  );
}

export function formatReport(lists: readonly ListReport[], limits: LimitsResult): string {
  const out: string[] = ['', 'Отчёт конвертера фильтров', '═'.repeat(25)];
  for (const list of lists) {
    const r = list.ruleset;
    out.push(
      '',
      `${list.title} (${list.id}), версия ${list.version ?? '—'}`,
      categoryLine('Сетевые фильтры:', list.stats.network),
      `  ${'Правила DNR:'.padEnd(18)} ${String(r.rules).padStart(6)} ` +
        `(block ${r.block}, allow ${r.allow}, allowAllRequests ${r.allowAllRequests}, regex ${r.regex})`,
      `  ${''.padEnd(18)} заглушки ${r.redirect}, удаление параметров ${r.removeparam}, ` +
        `заголовки ${r.modifyHeaders}; исключениями модификаторов удалено ` +
        `${r.modifierExceptions.dropped}, сужено ${r.modifierExceptions.narrowed}`,
      ...(r.redirectRuleDropped > 0
        ? [
            `  ${''.padEnd(18)} $redirect-rule без безусловной блокировки хоста: отброшено ` +
              `${r.redirectRuleDropped}`,
          ]
        : []),
      `  ${''.padEnd(18)} слито ${r.mergedFilters} фильтров «||host^» в ${r.mergedRules} правил ` +
        `с requestDomains; избыточных доменов ${r.redundantDomains}, дублей ${r.duplicates}`,
      ...(list.popups && list.popups.hosts + list.popups.rules + list.popups.exceptions > 0
        ? [
            `  ${'Всплывающие окна:'.padEnd(18)} хостов ${list.popups.hosts}, фильтров с условиями ` +
              `${list.popups.rules}, исключений ${list.popups.exceptions}`,
          ]
        : []),
      categoryLine('Косметика:', list.stats.cosmetic),
      ...(list.stats.scriptlet.total > 0
        ? [categoryLine('Скриптлеты:', list.stats.scriptlet)]
        : []),
      ...(list.scriptlets && list.scriptlets.calls > 0
        ? [
            `  ${''.padEnd(18)} вызовов ${list.scriptlets.calls} на ${list.scriptlets.hosts} хостах; ` +
              `бандлов: общих ${list.scriptlets.bundles.all}, по скриптлетам ` +
              `${list.scriptlets.bundles.hosts}, для site.* и host>> ${list.scriptlets.bundles.dynamic}; ` +
              `${(list.scriptlets.bytes / 1024).toFixed(0)} КБ`,
          ]
        : []),
      ...(list.cosmetic
        ? [
            `  ${''.padEnd(18)} общих: простых ${list.cosmetic.genericSimple}, прочих ${list.cosmetic.generic}${list.cosmetic.genericShared > 0 ? ` (из них ${list.cosmetic.genericShared} — повторы другого списка)` : ''} (+ ${list.cosmetic.conditional} с исключениями), ` +
              `доменных ${list.cosmetic.specificEntries} на ${list.cosmetic.specificDomains} доменах, ` +
              `исключений ${list.cosmetic.exceptionEntries}, стилей ${list.cosmetic.styleEntries}, ` +
              `процедурных ${list.cosmetic.proceduralEntries}`,
          ]
        : []),
      ...(list.stats.conditionalExcluded > 0
        ? [
            `  ${'Условия !#if:'.padEnd(18)} ${String(list.stats.conditionalExcluded).padStart(6)} ` +
              `строк для других платформ пропущено`,
          ]
        : []),
      ...skippedLines('сетевые', list.stats.network),
      ...skippedLines('косметика', list.stats.cosmetic),
      ...skippedLines('скриптлеты', list.stats.scriptlet),
    );
  }
  const total = lists.reduce((sum, l) => sum + l.ruleset.rules, 0);
  out.push(
    '',
    `Правил DNR во всех списках: ${total}; сверх гарантированного минимума — из общего лимита Chrome.`,
    'Лимиты DNR (правила — для включённых в манифесте, остальное — для всех rulesets):',
  );
  for (const u of limits.usage) {
    out.push(
      `  ${u.name.padEnd(38)} ${String(u.used).padStart(6)} / ${u.limit} (${percent(u.used, u.limit)})`,
    );
  }
  return out.join('\n');
}
