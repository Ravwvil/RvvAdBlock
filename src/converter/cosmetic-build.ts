// Сборка косметических данных из разобранных фильтров всех списков.
//
// - Простые общие селекторы («.class», «#id») → общая таблица всех списков: в страницу попадают
//   только те, чьи class и id на ней встретились (см. SIMPLE_SELECTOR_RE).
// - Остальные общие селекторы без исключений → один CSS-файл на список (вставляется через
//   insertCSS files). Если список наполовину и больше повторяет другой, для него собирается ещё и
//   файл без повторов.
// - Остальные общие селекторы, у которых где-то есть исключение (#@# или ~domain), → «условные»:
//   service worker вставляет их строкой, пропуская исключённые для текущего хоста.
// - Доменные селекторы и исключения → шарды по хешу домена, чтобы service worker
//   загружал только нужную часть данных.
// Исключения #@# действуют между списками (как в ABP): они только отменяют скрытие.
import {
  COSMETIC_SHARD_COUNT,
  genericCssPath,
  genericWithoutPath,
  HIDE_DECLARATION,
  isSimpleSelector,
  shardIndex,
  type CosmeticListMeta,
  type CosmeticMeta,
  type GenericSimpleFile,
  type Shard,
  type ShardEntry,
} from '../shared/cosmetic-format.ts';
import type { FilterListId } from '../shared/filter-lists.ts';
import type { ProceduralFilter } from '../shared/procedural.ts';
import { isPatternKey } from '../shared/domain.ts';
import type { CosmeticFilter } from './cosmetic.ts';
import type { HostException } from './network.ts';

/** Сколько селекторов в одном CSS-правиле общего файла (меньше — устойчивее, больше — компактнее). */
export const GENERIC_GROUP_SIZE = 50;

export interface CosmeticInput {
  readonly id: FilterListId;
  readonly filters: readonly CosmeticFilter[];
  readonly hostExceptions: readonly HostException[];
}

export interface CosmeticListStats {
  /** Простые общие селекторы («.class», «#id»): применяются по содержимому страницы. */
  genericSimple: number;
  /** Остальные общие селекторы — в CSS-файле. */
  generic: number;
  /** Сколько из них повторяют общие селекторы другого списка (см. genericWithout). */
  genericShared: number;
  /** Остальные общие селекторы с исключениями на отдельных доменах. */
  conditional: number;
  /** Доменов с доменными селекторами. */
  specificDomains: number;
  /** Пар «домен → селектор». */
  specificEntries: number;
  /** Пар «домен → исключение». */
  exceptionEntries: number;
  /** Общие селекторы, отключённые глобальным исключением #@# без доменов. */
  globallyExcepted: number;
  /** Пар «домен → стиль». */
  styleEntries: number;
  /** Пар «домен → процедурный фильтр». */
  proceduralEntries: number;
}

export interface CosmeticOutput {
  readonly meta: CosmeticMeta;
  /** Простые общие селекторы всех списков. */
  readonly simple: GenericSimpleFile;
  /** CSS общего файла по спискам (пустая строка — файла нет). */
  readonly genericCss: ReadonlyMap<FilterListId, string>;
  /** CSS общего файла без повторов из другого списка — для списков с genericWithout.file. */
  readonly genericWithoutCss: ReadonlyMap<FilterListId, string>;
  readonly shards: ReadonlyMap<FilterListId, readonly Shard[]>;
  readonly stats: ReadonlyMap<FilterListId, CosmeticListStats>;
}

function addToMap<T>(
  map: Map<string, Map<string, T>>,
  domain: string,
  key: string,
  value: T,
): void {
  let inner = map.get(domain);
  if (!inner) map.set(domain, (inner = new Map<string, T>()));
  inner.set(key, value);
}

function addTo(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(value);
}

export function genericCssText(selectors: readonly string[]): string {
  const chunks: string[] = [];
  for (let i = 0; i < selectors.length; i += GENERIC_GROUP_SIZE) {
    chunks.push(selectors.slice(i, i + GENERIC_GROUP_SIZE).join(',\n') + HIDE_DECLARATION + '\n');
  }
  return chunks.join('');
}

export function buildCosmetic(inputs: readonly CosmeticInput[]): CosmeticOutput {
  // 1. Исключения всех списков.
  const globalExceptions = new Set<string>(); // #@#sel без доменов
  const exceptionsByDomain = new Map<string, Set<string>>(); // domain#@#sel
  const exceptedSelectors = new Set<string>();
  const elemhide = new Set<string>();
  const generichide = new Set<string>();
  for (const input of inputs) {
    for (const f of input.filters) {
      if (!f.exception) continue;
      if (f.include.length === 0) globalExceptions.add(f.selector);
      for (const domain of f.include) {
        addTo(exceptionsByDomain, domain, f.selector);
        exceptedSelectors.add(f.selector);
      }
    }
    for (const e of input.hostExceptions) {
      for (const domain of e.domains) (e.kind === 'elemhide' ? elemhide : generichide).add(domain);
    }
  }

  // Маска списка — бит по его порядковому номеру.
  if (inputs.length > 30) throw new Error('Слишком много списков для маски простых селекторов');
  const simpleMasks = new Map<string, number>();
  const lists = {} as Record<FilterListId, CosmeticListMeta>;
  const genericCss = new Map<FilterListId, string>();
  const genericWithoutCss = new Map<FilterListId, string>();
  /** Общие селекторы уже обработанных списков — для поиска повторов. */
  const genericOfEarlier: [FilterListId, ReadonlySet<string>][] = [];
  const patterns = new Set<string>();
  const shards = new Map<FilterListId, Shard[]>();
  const stats = new Map<FilterListId, CosmeticListStats>();

  // 2. Каждый список отдельно — так его можно выключить. Исключения других списков при этом
  //    применяются к его селекторам на сборке (см. ниже), поэтому выключение списка с
  //    исключением не возвращает скрытие (README, «Исключения запекаются при сборке»).
  for (const [inputIndex, input] of inputs.entries()) {
    const generic = new Set<string>();
    const conditional = new Set<string>();
    const hide = new Map<string, Set<string>>();
    const styles = new Map<string, Map<string, string>>();
    const procs = new Map<string, Map<string, ProceduralFilter>>();
    const except = new Map<string, Set<string>>();
    let globallyExcepted = 0;

    for (const f of input.filters) {
      if (f.exception) continue;
      if (globalExceptions.has(f.selector)) {
        globallyExcepted++;
        continue;
      }
      if (f.kind !== 'hide') {
        // Стили и процедурные фильтры — только доменные (общие отсеяны при разборе).
        for (const domain of f.include) {
          if (f.kind === 'style' && f.css) addToMap(styles, domain, f.selector, f.css);
          if (f.kind === 'procedural' && f.procedural) {
            addToMap(procs, domain, f.selector, f.procedural);
          }
        }
      } else if (f.include.length === 0) {
        // Общий фильтр; «~a.com##sel» — общий с исключением на a.com.
        if (f.exclude.length > 0 || exceptedSelectors.has(f.selector)) conditional.add(f.selector);
        else generic.add(f.selector);
      } else {
        for (const domain of f.include) addTo(hide, domain, f.selector);
      }
      for (const domain of f.exclude) addTo(except, domain, f.selector);
    }
    // Селектор может быть одновременно безусловным (из одного фильтра) и условным (из другого).
    // Условие может быть двух видов: «~dom##sel» — на dom его скрывать нельзя, поэтому селектор
    // уходит из безусловных в условные; «#@#sel» из другого списка — исключение ставит тот список,
    // и безусловный вариант остаётся (у uBO общий фильтр без доменов тоже не действует там, где
    // есть исключение, — это даёт ownSelectors ниже).
    for (const selector of conditional) {
      if (exceptedSelectors.has(selector)) continue;
      if ([...except.values()].some((set) => set.has(selector))) {
        generic.delete(selector);
      } else {
        conditional.delete(selector);
      }
    }

    // Исключения других списков нужны только для селекторов этого списка.
    const ownSelectors = new Set<string>(conditional);
    for (const set of hide.values()) for (const s of set) ownSelectors.add(s);
    for (const map of [...styles.values(), ...procs.values()]) {
      for (const key of map.keys()) ownSelectors.add(key);
    }
    for (const [domain, selectors] of exceptionsByDomain) {
      for (const selector of selectors) {
        if (ownSelectors.has(selector)) addTo(except, domain, selector);
      }
    }

    const listShards: Record<string, ShardEntry>[] = Array.from(
      { length: COSMETIC_SHARD_COUNT },
      () => ({}),
    );
    const domains = [
      ...new Set([...hide.keys(), ...except.keys(), ...styles.keys(), ...procs.keys()]),
    ].sort();
    let specificEntries = 0;
    let exceptionEntries = 0;
    let styleEntries = 0;
    let proceduralEntries = 0;
    const byKey = <T>(map: Map<string, T> | undefined): [string, T][] =>
      [...(map ?? new Map<string, T>())].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (const domain of domains) {
      if (isPatternKey(domain)) patterns.add(domain);
      const entry: {
        h?: string[];
        x?: string[];
        s?: [string, string][];
        p?: [string, ProceduralFilter][];
      } = {};
      const h = hide.get(domain);
      const x = except.get(domain);
      if (h?.size) entry.h = [...h].sort();
      if (x?.size) entry.x = [...x].sort();
      const s = byKey(styles.get(domain));
      const p = byKey(procs.get(domain));
      if (s.length > 0) entry.s = s;
      if (p.length > 0) entry.p = p;
      specificEntries += entry.h?.length ?? 0;
      exceptionEntries += entry.x?.length ?? 0;
      styleEntries += s.length;
      proceduralEntries += p.length;
      const shard = listShards[shardIndex(domain)];
      if (shard) shard[domain] = entry;
    }

    // Простые селекторы — в общую таблицу (исключения для них уже разложены по шардам выше),
    // дальше речь только об остальных.
    let genericSimple = 0;
    for (const selector of [...generic, ...conditional]) {
      if (!isSimpleSelector(selector)) continue;
      simpleMasks.set(selector, (simpleMasks.get(selector) ?? 0) | (1 << inputIndex));
      generic.delete(selector);
      conditional.delete(selector);
      genericSimple++;
    }

    const genericSorted = [...generic].sort();
    genericCss.set(input.id, genericCssText(genericSorted));
    shards.set(input.id, listShards);

    // Повторы: список, который наполовину и больше состоит из общих селекторов одного из
    // предыдущих, получает второй файл — без них. Сравнение только с предыдущими списками:
    // иначе два списка могли бы уступить одни и те же селекторы друг другу.
    let shared: { list: FilterListId; count: number } | null = null;
    for (const [list, selectors] of genericOfEarlier) {
      let count = 0;
      for (const selector of generic) if (selectors.has(selector)) count++;
      if (count * 2 >= generic.size && count > (shared?.count ?? 0)) shared = { list, count };
    }
    const base = shared ? genericOfEarlier.find(([list]) => list === shared.list)?.[1] : undefined;
    const rest = base ? genericSorted.filter((selector) => !base.has(selector)) : [];
    if (shared && rest.length > 0) genericWithoutCss.set(input.id, genericCssText(rest));
    genericOfEarlier.push([input.id, generic]);

    lists[input.id] = {
      genericFile: genericSorted.length > 0 ? genericCssPath(input.id) : null,
      conditional: [...conditional].sort(),
      ...(shared
        ? {
            genericWithout: {
              list: shared.list,
              file: rest.length > 0 ? genericWithoutPath(input.id, shared.list) : null,
            },
          }
        : {}),
    };
    stats.set(input.id, {
      genericSimple,
      generic: genericSorted.length,
      genericShared: shared?.count ?? 0,
      conditional: conditional.size,
      specificDomains: hide.size,
      specificEntries,
      exceptionEntries,
      globallyExcepted,
      styleEntries,
      proceduralEntries,
    });
  }

  const byMask = new Map<number, string[]>();
  for (const [selector, mask] of simpleMasks) {
    const group = byMask.get(mask);
    if (group) group.push(selector);
    else byMask.set(mask, [selector]);
  }

  return {
    simple: {
      lists: inputs.map((input) => input.id),
      groups: [...byMask]
        .sort(([a], [b]) => a - b)
        .map(([mask, selectors]) => [mask, selectors.sort()] as const),
    },
    meta: {
      shardCount: COSMETIC_SHARD_COUNT,
      elemhide: [...elemhide].sort(),
      generichide: [...generichide].sort(),
      patterns: [...patterns].sort(),
      lists,
    },
    genericCss,
    genericWithoutCss,
    shards,
    stats,
  };
}
