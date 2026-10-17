// Разбор одной строки фильтра в unit-тестах конвертера: результат или пропуск. Если вышло не то,
// что ожидалось, тест падает с понятной ошибкой, а не на обращении к полю.
import { parseCosmeticFilter, type CosmeticFilter } from '../../../src/converter/cosmetic.ts';
import {
  convertNetworkFilter,
  type NetworkConversion,
  type NetworkConversionOptions,
  type RedirectResolver,
  type RedirectTarget,
} from '../../../src/converter/network.ts';
import { isSkip, type Skip } from '../../../src/converter/reasons.ts';

export const SCRIPT_LIKE: RedirectTarget['types'] = ['object', 'other', 'script', 'xmlhttprequest'];
const TARGETS: Record<string, RedirectTarget> = {
  'noop.js': { path: '/war/noop.js', types: SCRIPT_LIKE },
  'noop-1s.mp4': {
    path: '/war/noop-1s.mp4',
    types: ['media', 'object', 'other', 'xmlhttprequest'],
  },
  'noop-vast3.xml': { path: '/war/noop-vast3.xml', types: ['object', 'other', 'xmlhttprequest'] },
  empty: { path: '/war/empty', types: ['image', 'media', 'script', 'xmlhttprequest'] },
};
const ALIASES: Record<string, string> = {
  noopjs: 'noop.js',
  'abp-resource:blank-js': 'noop.js',
  'noopmp4-1s': 'noop-1s.mp4',
  'noopvast-3.0': 'noop-vast3.xml',
};

/** Несколько заглушек uBO с псевдонимами — вместо каталога из vendor/ubo/. */
export const resolveRedirect: RedirectResolver = (name) => TARGETS[ALIASES[name] ?? name] ?? null;

/** Сетевой фильтр, который должен сконвертироваться. */
export function converted(
  line: string,
  options: NetworkConversionOptions = { resolveRedirect },
): NetworkConversion {
  const result = convertNetworkFilter(line, options);
  if (isSkip(result)) throw new Error(`Ожидалась конвертация «${line}», пропуск ${result.skip}`);
  return result;
}

/** Сетевой фильтр, который должен быть пропущен. */
export function skipped(
  line: string,
  options: NetworkConversionOptions = { resolveRedirect },
): Skip {
  const result = convertNetworkFilter(line, options);
  if (!isSkip(result)) throw new Error(`Ожидался пропуск «${line}»`);
  return result;
}

/** Косметический фильтр, который должен разобраться. */
export function cosmeticFilter(line: string): CosmeticFilter {
  const result = parseCosmeticFilter(line);
  if (result === null || isSkip(result)) {
    throw new Error(`Ожидался косметический фильтр «${line}», получено ${JSON.stringify(result)}`);
  }
  return result;
}
