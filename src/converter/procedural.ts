// Компиляция косметических выражений со стилями и процедурными операторами (uBO «##», ABP и
// AdGuard «#?#», AdGuard «#$#» и «#$?#»). Результат:
// - hide — обычный CSS-селектор (например, :-abp-has(> .x) с простым аргументом → :has(> .x));
// - style — CSS-селектор и объявления (вставляются через insertCSS, как скрытие);
// - procedural — префикс, задачи и действие для движка content script (src/content/procedural.ts).
// Устроено как компилятор процедурных фильтров uBO: CSS до первого оператора — префикс,
// операторы — задачи по порядку, CSS между ними — «spath», последние :remove()/:style() — действие.
import { generate, parse, walk, type CssNode } from 'css-tree';
import type { ProceduralAction, ProceduralFilter, ProceduralTask } from '../shared/procedural.ts';
import { skip, type Skip } from './reasons.ts';
import { checkSelector } from './selector.ts';

export type CompiledExpression =
  | { readonly kind: 'hide'; readonly selector: string }
  | { readonly kind: 'style'; readonly selector: string; readonly declarations: string }
  | { readonly kind: 'procedural'; readonly filter: ProceduralFilter };

/** Операторы, превращающие набор элементов в новый (кроме :has/:not — у них особый случай). */
const TASK_OPERATORS = new Set([
  'has-text',
  'contains',
  '-abp-contains',
  'upward',
  'nth-ancestor',
  'xpath',
  'matches-css',
  'matches-css-before',
  'matches-css-after',
  'matches-attr',
  'matches-media',
  'matches-path',
  'min-text-length',
  'others',
  'watch-attr',
  'watch-attrs',
  'if',
  'if-not',
]);
const ACTION_OPERATORS = new Set(['remove', 'remove-attr', 'remove-class', 'style']);
/** Требуют мира страницы или Shadow DOM — не поддерживаются. */
const UNSUPPORTED_OPERATORS = new Set([
  '-abp-properties',
  'matches-property',
  'matches-prop',
  'shadow',
  'spath',
]);

/**
 * Выражение похоже на процедурное — в нём есть оператор, который знает компилятор (в том числе
 * неподдерживаемый: тогда в отчёте будет точная причина), или :has(): внутри может быть
 * процедурное подвыражение. Такое выражение отдаётся компилятору, даже если проверка селектора
 * его не приняла.
 */
const PROCEDURAL_HINT_RE = new RegExp(
  // Имена — только латиница и «-»: экранировать нечего.
  `:(?:${[...TASK_OPERATORS, ...ACTION_OPERATORS, ...UNSUPPORTED_OPERATORS, '-abp-has', 'has'].join('|')})\\(`,
  'i',
);

export function looksProcedural(expression: string): boolean {
  return PROCEDURAL_HINT_RE.test(expression);
}

const MAX_UPWARD = 256;

/** Индекс закрывающей скобки для «(» на позиции open (кавычки и «\» учитываются). */
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
    } else if (c === '"' || c === "'") {
      const end = skipQuoted(text, i);
      if (end < 0) return -1;
      i = end;
    } else if (c === '(') {
      depth++;
    } else if (c === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Индекс закрывающей кавычки строки, начатой на позиции start. */
function skipQuoted(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

/** Снимает внешние кавычки аргумента AdGuard: :contains("текст"). */
function unquote(arg: string): string {
  const t = arg.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t.endsWith(t[0])) return t.slice(1, -1);
  return t;
}

/** «/re/flags» → [re, flags]; иначе null. */
function regexLiteral(text: string): readonly [string, string] | null {
  const m = /^\/(.+)\/([gimsuy]*)$/.exec(text);
  return m?.[1] !== undefined ? [m[1], m[2] ?? ''] : null;
}

function validRegex(source: string, flags: string): boolean {
  try {
    new RegExp(source, flags);
    return true;
  } catch {
    return false;
  }
}

/** Текстовый шаблон: подстрока или корректный «/re/flags». */
function textPattern(arg: string): string | Skip {
  const value = unquote(arg);
  if (value === '') return skip('procedural-invalid', 'empty');
  const re = regexLiteral(value);
  if (re && !validRegex(re[0], re[1])) return skip('procedural-invalid', 'regex');
  return value;
}

/** Литерал с «*» как «что угодно» → регулярное выражение целиком; «/re/» — как есть. */
function wildcardRegex(value: string): readonly [string, string] | Skip {
  const re = regexLiteral(value);
  if (re) return validRegex(re[0], re[1]) ? re : skip('procedural-invalid', 'regex');
  const escaped = value.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*');
  return [`^${escaped}$`, ''];
}

/** :matches-css(prop: value) и вариант AdGuard :matches-css(before, prop: value). */
function matchesCss(name: string, arg: string): ProceduralTask | Skip {
  let pseudo: '' | 'before' | 'after' =
    name === 'matches-css-before' ? 'before' : name === 'matches-css-after' ? 'after' : '';
  let text = arg.trim();
  const legacy = /^(before|after)\s*,\s*/.exec(text);
  if (legacy?.[1] && pseudo === '') {
    pseudo = legacy[1] as 'before' | 'after';
    text = text.slice(legacy[0].length);
  }
  const colon = text.indexOf(':');
  if (colon <= 0) return skip('procedural-invalid', name);
  const property = text.slice(0, colon).trim();
  if (!/^-?[a-z][a-z-]*$/i.test(property)) return skip('procedural-invalid', name);
  const value = wildcardRegex(text.slice(colon + 1).trim());
  if ('skip' in value) return value;
  return ['matches-css', pseudo, property, value];
}

/** :matches-attr("name"="value"), name="value", /re/=/re/, name. */
function matchesAttr(arg: string): ProceduralTask | Skip {
  const m = /^\s*("[^"]*"|\/(?:\\.|[^/])+\/[gimsu]*|[^=\s]+)\s*(?:=\s*("[^"]*"|.*?))?\s*$/.exec(
    arg,
  );
  if (!m?.[1]) return skip('procedural-invalid', 'matches-attr');
  const name = wildcardRegex(unquote(m[1]));
  if ('skip' in name) return name;
  const rawValue = m[2] === undefined ? null : unquote(m[2]);
  const value: readonly [string, string] | Skip =
    rawValue === null ? ['', ''] : wildcardRegex(rawValue);
  if ('skip' in value) return value;
  return ['matches-attr', name, value];
}

/**
 * Объявления стиля: только безопасные (без url(), @, скобок-«побегов») и с !important —
 * иначе стиль уровня USER уступил бы стилям страницы.
 */
export function normalizeDeclarations(text: string): string | Skip {
  const trimmed = text.trim();
  if (trimmed === '') return skip('style-invalid', 'empty');
  if (
    /[{}\\@<>]|\/\*|url\s*\(|image-set|image\s*\(|expression|javascript:|-moz-binding|behavior/i.test(
      trimmed,
    )
  ) {
    return skip('style-invalid', 'unsafe');
  }
  let failed = false;
  let ast: CssNode;
  try {
    ast = parse(trimmed, {
      context: 'declarationList',
      onParseError: () => {
        failed = true;
      },
    });
  } catch {
    return skip('style-invalid', 'syntax');
  }
  if (failed) return skip('style-invalid', 'syntax');
  let count = 0;
  let bad = false;
  walk(ast, (node) => {
    if (node.type === 'Declaration') {
      count++;
      if (!/^-?[a-z][a-z-]*$/i.test(node.property)) bad = true;
      node.important = true;
    } else if (node.type === 'Raw') {
      bad = true;
    }
  });
  if (bad || count === 0) return skip('style-invalid', 'syntax');
  return generate(ast);
}

interface Scanned {
  readonly selector: string;
  readonly tasks: ProceduralTask[];
  readonly action: ProceduralAction | null;
}

/** Закрывает висящий комбинатор: «div :has-text(x)» — это «div *:has-text(x)». */
function closeCombinator(css: string): string {
  return /(^|[\s>+~])$/.test(css) && css.trim() !== '' ? `${css.trimEnd()} *` : css.trim();
}

/** Проверка CSS-части выражения; relative — может начинаться с комбинатора. */
function cssProblem(css: string, relative: boolean): Skip | null {
  if (css === '') return null;
  const probe = /^[>+~]/.test(css) ? (relative ? `:scope ${css}` : '') : css;
  if (probe === '') return skip('procedural-invalid', 'combinator');
  return checkSelector(probe);
}

function spathProblem(css: string): Skip | null {
  const probe = /^[\s>+~]/.test(css) ? `a ${css.trim()}` : `a${css}`;
  return checkSelector(probe);
}

/**
 * Разбирает выражение. relative — подвыражение :has()/:not(): может начинаться с комбинатора.
 * Действие допустимо только в конце выражения верхнего уровня.
 */
function scan(text: string, relative: boolean, allowAction: boolean): Scanned | Skip {
  let selector: string | null = null;
  const tasks: ProceduralTask[] = [];
  let action: ProceduralAction | null = null;
  let segment = '';

  const flush = (): Skip | null => {
    if (selector === null) {
      selector = closeCombinator(segment);
      segment = '';
      return cssProblem(selector, relative);
    }
    const css = segment.trim() === '' ? '' : segment;
    segment = '';
    if (css === '') return null;
    const problem = spathProblem(css);
    if (problem) return problem;
    tasks.push(['spath', /^[\s]/.test(css) ? ` ${css.trim()}` : css.trimEnd()]);
    return null;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? '';
    if (action) {
      if (!/\s/.test(c)) return skip('procedural-invalid', 'after-action');
      continue;
    }
    if (c === '\\') {
      segment += text.slice(i, i + 2);
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      const end = skipQuoted(text, i);
      if (end < 0) return skip('procedural-invalid', 'quote');
      segment += text.slice(i, end + 1);
      i = end;
      continue;
    }
    if (c === '[') {
      let end = i + 1;
      while (end < text.length && text[end] !== ']') {
        if (text[end] === '"' || text[end] === "'") end = skipQuoted(text, end);
        if (end < 0) return skip('procedural-invalid', 'attribute');
        end++;
      }
      segment += text.slice(i, end + 1);
      i = end;
      continue;
    }
    if (c !== ':' || text[i + 1] === ':') {
      if (c === ':') {
        segment += '::';
        i++;
      } else if (c === '(') {
        const end = closingParen(text, i);
        if (end < 0) return skip('procedural-invalid', 'paren');
        segment += text.slice(i, end + 1);
        i = end;
      } else {
        segment += c;
      }
      continue;
    }

    const nameMatch = /^:(-?[a-z][\w-]*)/i.exec(text.slice(i));
    const name = nameMatch?.[1]?.toLowerCase() ?? '';
    const open = i + (nameMatch?.[0].length ?? 1);
    if (!nameMatch || text[open] !== '(') {
      segment += nameMatch?.[0] ?? c;
      i += (nameMatch?.[0].length ?? 1) - 1;
      continue;
    }
    const close = closingParen(text, open);
    if (close < 0) return skip('procedural-invalid', 'paren');
    const arg = text.slice(open + 1, close);
    const whole = text.slice(i, close + 1);
    i = close;

    if (UNSUPPORTED_OPERATORS.has(name)) return skip('procedural-unsupported', name);

    if (
      name === 'has' ||
      name === '-abp-has' ||
      name === 'not' ||
      name === 'is' ||
      name === 'where'
    ) {
      const inner = scan(arg, true, false);
      if ('skip' in inner) return inner;
      const plain = inner.tasks.length === 0;
      const nestedHas = /:(?:-abp-)?has\(/i.test(inner.selector);
      if (plain && !(name !== 'not' && name !== 'is' && name !== 'where' && nestedHas)) {
        // Обычный CSS: :-abp-has → :has, остальное как есть.
        const native = name === '-abp-has' ? 'has' : name;
        segment += `:${native}(${inner.selector})`;
        continue;
      }
      if (name === 'is' || name === 'where') return skip('procedural-unsupported', name);
      const problem = flush();
      if (problem) return problem;
      tasks.push([
        name === 'not' ? 'if-not' : 'if',
        { selector: inner.selector, tasks: inner.tasks },
      ]);
      continue;
    }

    if (ACTION_OPERATORS.has(name)) {
      if (!allowAction) return skip('procedural-invalid', 'nested-action');
      const problem = flush();
      if (problem) return problem;
      if (name === 'remove') {
        if (arg.trim() !== '') return skip('procedural-invalid', 'remove');
        action = ['remove'];
      } else if (name === 'style') {
        const declarations = normalizeDeclarations(arg);
        if (typeof declarations !== 'string') return declarations;
        action = ['style', declarations];
      } else {
        const pattern = textPattern(arg);
        if (typeof pattern !== 'string') return pattern;
        action = [name === 'remove-attr' ? 'remove-attr' : 'remove-class', pattern];
      }
      continue;
    }

    if (!TASK_OPERATORS.has(name)) {
      // Обычный псевдокласс с аргументом (:nth-child(2), :lang(ru) …).
      segment += whole;
      continue;
    }
    const problem = flush();
    if (problem) return problem;
    const task = compileTask(name, arg);
    if ('skip' in task) return task;
    tasks.push(task);
  }
  const problem = flush();
  if (problem) return problem;
  return { selector: selector ?? '', tasks, action };
}

function compileTask(name: string, arg: string): ProceduralTask | Skip {
  switch (name) {
    case 'has-text':
    case 'contains':
    case '-abp-contains': {
      const pattern = textPattern(arg);
      return typeof pattern === 'string' ? ['has-text', pattern] : pattern;
    }
    case 'upward':
    case 'nth-ancestor': {
      const value = arg.trim();
      if (/^\d+$/.test(value)) {
        const n = Number(value);
        return n >= 1 && n <= MAX_UPWARD ? ['upward', n] : skip('procedural-invalid', name);
      }
      if (name === 'nth-ancestor') return skip('procedural-invalid', name);
      const problem = checkSelector(value);
      return problem ?? ['upward', value];
    }
    case 'xpath': {
      const expr = unquote(arg);
      return expr === '' ? skip('procedural-invalid', 'xpath') : ['xpath', expr];
    }
    case 'matches-css':
    case 'matches-css-before':
    case 'matches-css-after':
      return matchesCss(name, arg);
    case 'matches-attr':
      return matchesAttr(arg);
    case 'matches-media': {
      const query = unquote(arg);
      return query === '' ? skip('procedural-invalid', name) : ['matches-media', query];
    }
    case 'matches-path': {
      const pattern = textPattern(arg);
      return typeof pattern === 'string' ? ['matches-path', pattern] : pattern;
    }
    case 'min-text-length': {
      const value = arg.trim();
      return /^\d+$/.test(value)
        ? ['min-text-length', Number(value)]
        : skip('procedural-invalid', name);
    }
    case 'others':
      return arg.trim() === '' ? ['others'] : skip('procedural-invalid', name);
    case 'watch-attr':
    case 'watch-attrs':
      return ['watch-attr', unquote(arg).replace(/\s+/g, '')];
    case 'if':
    case 'if-not': {
      const inner = scan(arg, true, false);
      if ('skip' in inner) return inner;
      return [name, { selector: inner.selector, tasks: inner.tasks }];
    }
    default:
      return skip('procedural-unsupported', name);
  }
}

/** Стиль или действие AdGuard в фигурных скобках: «sel { свойства }», «{ remove: true; }». */
function splitBraces(text: string): { selector: string; body: string } | null {
  const trimmed = text.trim();
  if (!trimmed.endsWith('}')) return null;
  const open = trimmed.lastIndexOf('{');
  if (open <= 0) return null;
  return { selector: trimmed.slice(0, open).trim(), body: trimmed.slice(open + 1, -1).trim() };
}

/**
 * Компилирует выражение косметического фильтра.
 * braces — синтаксис AdGuard «#$#» / «#$?#» (и «##sel {…}» в EasyList): стиль в фигурных скобках.
 */
export function compileExpression(text: string, braces: boolean): CompiledExpression | Skip {
  let expression = text.trim();
  let braceAction: ProceduralAction | null = null;
  if (braces) {
    const parts = splitBraces(expression);
    if (!parts) return skip('style-invalid', 'braces');
    expression = parts.selector;
    if (/^remove\s*:\s*true\s*;?$/i.test(parts.body)) {
      braceAction = ['remove'];
    } else {
      const declarations = normalizeDeclarations(parts.body);
      if (typeof declarations !== 'string') return declarations;
      braceAction = ['style', declarations];
    }
  }
  const scanned = scan(expression, false, braceAction === null);
  if ('skip' in scanned) return scanned;
  const action = braceAction ?? scanned.action ?? (['hide'] as const);
  const { selector, tasks } = scanned;

  if (tasks.length === 0 && selector !== '') {
    if (action[0] === 'hide') {
      const problem = checkSelector(selector);
      return problem ?? { kind: 'hide', selector };
    }
    if (action[0] === 'style') return { kind: 'style', selector, declarations: action[1] };
  }
  if (selector === '' && tasks.length === 0) return skip('procedural-invalid', 'empty');
  const filter: ProceduralFilter = { selector, tasks, action };
  return { kind: 'procedural', filter };
}
