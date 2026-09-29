// Построчная обработка списка фильтров: классификация строк, конвертация, статистика.
import { parseCosmeticFilter, type CosmeticFilter } from './cosmetic.ts';
import {
  convertNetworkFilter,
  type ConvertedRule,
  type HostException,
  type NetworkConversionOptions,
} from './network.ts';
import { preprocessLines } from './preprocess.ts';
import { isSkip, skipKey, type Skip } from './reasons.ts';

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
}

export interface CompiledList {
  readonly network: ConvertedRule[];
  readonly hostExceptions: HostException[];
  readonly cosmetic: CosmeticFilter[];
  readonly stats: ListStats;
}

const emptyCategory = (): CategoryStats => ({ total: 0, converted: 0, skipped: {} });

function countSkip(category: CategoryStats, s: Skip): void {
  const key = skipKey(s);
  category.skipped[key] = (category.skipped[key] ?? 0) + 1;
}

export function compileList(text: string, options: NetworkConversionOptions = {}): CompiledList {
  const network: ConvertedRule[] = [];
  const hostExceptions: HostException[] = [];
  const cosmetic: CosmeticFilter[] = [];
  const stats: ListStats = {
    lines: 0,
    ignored: 0,
    conditionalExcluded: 0,
    network: emptyCategory(),
    cosmetic: emptyCategory(),
  };

  const allLines = text.split(/\r?\n/);
  const { lines, excluded } = preprocessLines(allLines);
  stats.lines = allLines.length;
  stats.conditionalExcluded = excluded;
  // Сами директивы !#if / !#else / !#endif считаются служебными строками.
  stats.ignored = allLines.length - lines.length - excluded;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    // Комментарии «!», заголовок «[Adblock Plus 2.0]». Строки «[$…]» — модификаторы AdGuard, их разбирает косметика.
    if (line === '' || line.startsWith('!') || (line.startsWith('[') && !line.startsWith('[$'))) {
      stats.ignored++;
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
    const networkResult = convertNetworkFilter(line, options);
    if (isSkip(networkResult)) {
      countSkip(stats.network, networkResult);
    } else {
      stats.network.converted++;
      network.push(...networkResult.rules);
      hostExceptions.push(...networkResult.hostExceptions);
    }
  }
  return { network, hostExceptions, cosmetic, stats };
}
