// Проверка CSS-селекторов косметических фильтров на этапе сборки (css-tree — только devDependency).
// Цель: в итоговый CSS попадают только стандартные селекторы, которые понимает Chrome,
// и ничего, что могло бы «вырваться» из правила (фигурные скобки, комментарии).
import { parse, walk, type CssNode } from 'css-tree';
import { skip, type Skip } from './reasons.ts';

/** Стандартные псевдоклассы, поддерживаемые Chrome 120+. */
const ALLOWED_PSEUDO_CLASSES = new Set([
  'active',
  'any-link',
  'autofill',
  'checked',
  'default',
  'defined',
  'dir',
  'disabled',
  'empty',
  'enabled',
  'first-child',
  'first-of-type',
  'focus',
  'focus-visible',
  'focus-within',
  'fullscreen',
  'has',
  'hover',
  'in-range',
  'indeterminate',
  'invalid',
  'is',
  'lang',
  'last-child',
  'last-of-type',
  'link',
  'modal',
  'not',
  'nth-child',
  'nth-last-child',
  'nth-last-of-type',
  'nth-of-type',
  'only-child',
  'only-of-type',
  'optional',
  'out-of-range',
  'picture-in-picture',
  'placeholder-shown',
  'popover-open',
  'read-only',
  'read-write',
  'required',
  'root',
  'scope',
  'target',
  'user-invalid',
  'user-valid',
  'valid',
  'visited',
  'where',
  // Псевдоэлементы CSS2 в записи с одним двоеточием.
  'after',
  'before',
  'first-letter',
  'first-line',
]);

const ALLOWED_PSEUDO_ELEMENTS = new Set([
  'after',
  'backdrop',
  'before',
  'file-selector-button',
  'first-letter',
  'first-line',
  'marker',
  'placeholder',
  'selection',
]);

/** Расширенные (процедурные) псевдоклассы ABP/uBO/AdGuard: их разбирает компилятор (procedural.ts), а не проверка селектора. */
const PROCEDURAL_PSEUDO_CLASSES = new Set([
  '-abp-contains',
  '-abp-has',
  '-abp-properties',
  'contains',
  'has-text',
  'if',
  'if-not',
  'matches-attr',
  'matches-css',
  'matches-css-after',
  'matches-css-before',
  'matches-media',
  'matches-path',
  'matches-property',
  'min-text-length',
  'nth-ancestor',
  'others',
  'remove',
  'remove-attr',
  'remove-class',
  'shadow',
  'style',
  'upward',
  'watch-attr',
  'watch-attrs',
  'xpath',
]);

const MAX_SELECTOR_LENGTH = 2048;

/** null — селектор годится; иначе причина пропуска. */
export function checkSelector(selector: string): Skip | null {
  if (selector === '' || selector.length > MAX_SELECTOR_LENGTH) return skip('invalid-selector');
  // «selector { свойства }» — синтаксис uBO/AdGuard для внедрения стилей, а не для скрытия.
  if (/^[^{}]+\{[^{}]*\}$/.test(selector)) return skip('css-injection');
  if (/[{}\r\n]|\/\*|\*\//.test(selector)) return skip('unsafe-selector');

  let parseFailed = false;
  let ast;
  try {
    ast = parse(selector, {
      context: 'selectorList',
      onParseError: () => {
        parseFailed = true;
      },
    });
  } catch {
    return skip('invalid-selector');
  }
  if (parseFailed) return skip('invalid-selector');

  let problem: Skip | null = null;
  let hasRaw = false;
  // css-tree принимает «:has(x)s» (имя тега после псевдокласса), Chrome — нет: имя тега может
  // стоять только в начале составного селектора. Такая опечатка встречается в списках.
  walk(ast, {
    visit: 'Selector',
    enter(node) {
      let compoundStart = true;
      node.children.forEach((child) => {
        if (child.type === 'Combinator') {
          compoundStart = true;
          return;
        }
        if (child.type === 'TypeSelector' && !compoundStart) problem ??= skip('invalid-selector');
        compoundStart = false;
      });
    },
  });
  if (problem) return problem;
  // Chrome не принимает :has() внутри :has() и псевдоэлементы внутри :has().
  let hasDepth = 0;
  walk(ast, {
    enter(node: CssNode) {
      if (problem) return;
      if (node.type === 'PseudoClassSelector') {
        const name = node.name.toLowerCase();
        if (PROCEDURAL_PSEUDO_CLASSES.has(name)) problem = skip('procedural', name);
        else if (!ALLOWED_PSEUDO_CLASSES.has(name)) problem = skip('unsupported-pseudo', name);
        else if (name === 'has') {
          if (hasDepth > 0) problem = skip('unsupported-pseudo', 'nested-has');
          hasDepth++;
        }
      } else if (node.type === 'PseudoElementSelector') {
        const name = node.name.toLowerCase();
        if (!ALLOWED_PSEUDO_ELEMENTS.has(name)) problem = skip('unsupported-pseudo', '::' + name);
        else if (hasDepth > 0) problem = skip('unsupported-pseudo', 'pseudo-element-in-has');
      } else if (node.type === 'Raw') {
        hasRaw = true;
      }
    },
    leave(node: CssNode) {
      if (node.type === 'PseudoClassSelector' && node.name.toLowerCase() === 'has') hasDepth--;
    },
  });
  if (problem) return problem;
  // Raw-узлы — фрагменты, которые css-tree не смог разобрать структурно.
  return hasRaw ? skip('invalid-selector') : null;
}
