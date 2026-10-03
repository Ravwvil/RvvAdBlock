// Построчная обработка списка фильтров: классификация строк, конвертация, статистика.
import type { BadfilterIndex } from './badfilter.ts';
import { parseCosmeticFilter, type CosmeticFilter } from './cosmetic.ts';
import {
  convertNetworkFilter,
  type ConvertedRule,
  type HostException,
  type ModifierException,
  type NetworkConversionOptions,
} from './network.ts';
import type { PopupFilter } from './popup.ts';
import { preprocessLines } from './preprocess.ts';
import { isSkip, skip, skipKey, type Skip } from './reasons.ts';
import {
  parseScriptletFilter,
  type ScriptletFilter,
  type ScriptletParseOptions,
} from './scriptlet.ts';

export interface CategoryStats {
  /** Сколько строк относится к категории. */
  total: number;
  /** Сколько принято (сконвертировано). */
  converted: number;
  /** Пропущенные — по ключам «причина» или «причина:деталь». */
  skipped: Record<string, number>;
}

export interface ListStats {
  lines: number;
  /** Пустые строки, комментарии, заголовок, директивы препроцессора. */
  ignored: number;
  /** Строки из ветвей !#if, условие которых ложно для Chromium MV3. */
  conditionalExcluded: number;
  network: CategoryStats;
  cosmetic: CategoryStats;
  scriptlet: CategoryStats;
}

export interface CompiledList {
  readonly network: ConvertedRule[];
  readonly hostExceptions: HostException[];
  /** Исключения модификаторов (@@…$redirect, @@…$removeparam…) — действуют на все списки. */
  readonly modifierExceptions: ModifierException[];
  /** Фильтры $popup: таблица всплывающих окон (не правила DNR). */
  readonly popups: PopupFilter[];
  readonly cosmetic: CosmeticFilter[];
  readonly scriptlets: ScriptletFilter[];
  readonly stats: ListStats;
}

export interface CompileOptions extends NetworkConversionOptions {
  /** $badfilter из всех встроенных списков (они отменяют фильтры и в других списках). */
  readonly badfilters?: BadfilterIndex;
  /** Без таблицы скриптлетов uBO скриптлеты пропускаются как косметика. */
  readonly scriptlets?: ScriptletParseOptions;
}

const emptyCategory = (): CategoryStats => ({ total: 0, converted: 0, skipped: {} });

function countSkip(category: CategoryStats, s: Skip): void {
  const key = skipKey(s);
  category.skipped[key] = (category.skipped[key] ?? 0) + 1;
}

/** Строки списка, которые нужно разобрать: активные ветви !#if, без комментариев и заголовка. */
export function filterLines(text: string): { lines: string[]; total: number; excluded: number } {
  const allLines = text.split(/\r?\n/);
  const { lines, excluded } = preprocessLines(allLines);
  return { lines, total: allLines.length, excluded };
}

/** Комментарий «!» или заголовок «[Adblock Plus 2.0]». Строки «[$…]» — модификаторы AdGuard. */
export function isCommentLine(line: string): boolean {
  return line === '' || line.startsWith('!') || (line.startsWith('[') && !line.startsWith('[$'));
}

export function compileList(text: string, options: CompileOptions = {}): CompiledList {
  const network: ConvertedRule[] = [];
  const hostExceptions: HostException[] = [];
  const modifierExceptions: ModifierException[] = [];
  const popups: PopupFilter[] = [];
  const cosmetic: CosmeticFilter[] = [];
  const scriptlets: ScriptletFilter[] = [];
  const stats: ListStats = {
    lines: 0,
    ignored: 0,
    conditionalExcluded: 0,
    network: emptyCategory(),
    cosmetic: emptyCategory(),
    scriptlet: emptyCategory(),
  };

  const { lines, total, excluded } = filterLines(text);
  stats.lines = total;
  stats.conditionalExcluded = excluded;
  // Сами директивы !#if / !#else / !#endif считаются служебными строками.
  stats.ignored = total - lines.length - excluded;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (isCommentLine(line)) {
      stats.ignored++;
      continue;
    }

    const scriptletResult = options.scriptlets
      ? parseScriptletFilter(line, options.scriptlets)
      : null;
    if (scriptletResult !== null) {
      stats.scriptlet.total++;
      if (isSkip(scriptletResult)) {
        countSkip(stats.scriptlet, scriptletResult);
      } else {
        stats.scriptlet.converted++;
        scriptlets.push(scriptletResult);
      }
      continue;
    }

    const cosmeticResult = parseCosmeticFilter(line);
    if (cosmeticResult !== null) {
      stats.cosmetic.total++;
      if (isSkip(cosmeticResult)) {
        countSkip(stats.cosmetic, cosmeticResult);
      } else {
        stats.cosmetic.converted++;
        cosmetic.push(cosmeticResult);
      }
      continue;
    }

    stats.network.total++;
    const verdict = options.badfilters?.resolve(line) ?? null;
    if (verdict && 'cancel' in verdict) {
      countSkip(stats.network, skip('badfilter-cancelled'));
      continue;
    }
    const networkResult = convertNetworkFilter(verdict ? verdict.rewrite : line, options);
    if (isSkip(networkResult)) {
      countSkip(stats.network, networkResult);
    } else {
      stats.network.converted++;
      network.push(...networkResult.rules);
      hostExceptions.push(...networkResult.hostExceptions);
      modifierExceptions.push(...networkResult.modifierExceptions);
      popups.push(...networkResult.popups);
    }
  }
  return { network, hostExceptions, modifierExceptions, popups, cosmetic, scriptlets, stats };
}

/** Собирает $badfilter из текста списка в общий индекс (первый проход сборки). */
export function collectBadfilters(text: string, index: BadfilterIndex): void {
  for (const rawLine of filterLines(text).lines) {
    const line = rawLine.trim();
    if (!isCommentLine(line) && /badfilter/i.test(line)) index.add(line);
  }
}
