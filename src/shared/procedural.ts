// Процедурные косметические фильтры в скомпилированном виде: общий формат для сборки
// (src/converter/procedural.ts) и content script (src/content/procedural.ts). Устроено как
// в uBO: CSS-префикс выбирает кандидатов, задачи по очереди превращают набор элементов в
// новый набор, действие применяется к результату.

/** Шаблон текста: строка ищется как подстрока, «/re/flags» — как регулярное выражение. */
export type TextPattern = string;

export type ProceduralTask =
  /** Текст элемента подходит под шаблон (:has-text, :contains, :-abp-contains). */
  | readonly ['has-text', TextPattern]
  /** n-й предок или ближайший предок по селектору (:upward, :nth-ancestor). */
  | readonly ['upward', number | string]
  /** Узлы XPath относительно элемента (:xpath). */
  | readonly ['xpath', string]
  /** Вычисленный стиль: [псевдоэлемент '' | 'before' | 'after', свойство, [regex, флаги]]. */
  | readonly ['matches-css', '' | 'before' | 'after', string, readonly [string, string]]
  /** Атрибут: [regex имени, флаги], [regex значения, флаги]; значение '' — любое. */
  | readonly ['matches-attr', readonly [string, string], readonly [string, string]]
  | readonly ['matches-media', string]
  /** Путь страницы (pathname + search) подходит под шаблон. */
  | readonly ['matches-path', TextPattern]
  | readonly ['min-text-length', number]
  /** Все элементы, кроме найденных, их предков и потомков (:others). */
  | readonly ['others']
  /** Перепроверять при изменении этих атрибутов (через запятую; '' — любых). */
  | readonly ['watch-attr', string]
  /** Оставить элемент, если подвыражение находит что-то внутри него (:has, :if). */
  | readonly ['if', ProceduralSelector]
  /** Оставить элемент, если подвыражение ничего не находит (:not, :if-not). */
  | readonly ['if-not', ProceduralSelector]
  /** Продолжение CSS после процедурного оператора: «> a», «.cls», «+ div». */
  | readonly ['spath', string];

export interface ProceduralSelector {
  /** CSS-префикс; '' — сам контекст (документ или элемент подвыражения). */
  readonly selector: string;
  readonly tasks: readonly ProceduralTask[];
}

export type ProceduralAction =
  | readonly ['hide']
  | readonly ['remove']
  | readonly ['remove-attr', TextPattern]
  | readonly ['remove-class', TextPattern]
  /** Объявления CSS (уже с !important), применяются через атрибут-маркер. */
  | readonly ['style', string];

export interface ProceduralFilter extends ProceduralSelector {
  readonly action: ProceduralAction;
}

/** Имя атрибута-маркера: его выбирает content script, CSS для него вставляет service worker. */
export const PROCEDURAL_TOKEN_RE = /^rvv[a-z0-9]{8,24}$/;

/** Значение маркера для скрытия; для стилей — «s0», «s1» … по номеру фильтра со стилем. */
export const HIDE_MARK = 'h';

/** CSS для маркеров: скрытие и стили процедурных фильтров документа. */
export function markerCss(token: string, styles: readonly string[]): string {
  let css = `[${token}~="${HIDE_MARK}"]{display:none!important}\n`;
  styles.forEach((declarations, i) => {
    css += `[${token}~="s${i}"]{${declarations}}\n`;
  });
  return css;
}
